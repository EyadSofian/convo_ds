import { requireTemplateAccess, templateAccessPredicate } from '../channels/template-access.js';
import type { Principal } from '@convo/domain';
import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { authorize, bindingsComplete, defineWhatsAppTemplate, filterFromConditions, nextScheduledAt, parseTemplateBindings, type AutomationStep, type AutomationWorkflow, type ConditionDocument, type PermissionKey, type ScheduleDefinition, type SqlExecutor } from '@convo/domain';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import { AuthorizationService } from '../authorization/authorization.service.js';
import type { ApiConfig } from '../config.js';
import { ApiHttpError } from '../http-error.js';
import { unlessConstraint } from '../pg-error.js';
import { requireRow } from '../require-row.js';
import { OpaqueCursorCodec } from '../pagination.js';
import { API_CONFIG } from '../tokens.js';
import type { AutomationInput, AutomationListQuery, AutomationRunsQuery } from './automation-request.js';

export interface AutomationTemplate { readonly key: string; readonly category: string; readonly name: string; readonly description: string; readonly preset: AutomationWorkflow }
export interface WhatsAppAutomationTemplate {readonly id:string;readonly connectionId:string;readonly providerTemplateId:string;readonly templateName:string;readonly language:string;readonly category:string;readonly status:string;readonly components:readonly unknown[];readonly variables:readonly string[];readonly lastSyncedAt:string}
export interface AutomationRecord { readonly id: string; readonly name: string; readonly description: string | null; readonly templateKey: string | null; readonly state: 'draft'|'active'|'paused'|'archived'; readonly workflow: AutomationWorkflow; readonly timezone: string; readonly nextRunAt: string|null; readonly lastRunAt: string|null; readonly version: number }
interface RawAutomation { readonly id:string; readonly name:string; readonly description:string|null; readonly template_key:string|null; readonly state:AutomationRecord['state']; readonly workflow:AutomationWorkflow; readonly timezone:string; readonly next_run_at:string|null; readonly last_run_at:string|null; readonly version:number }
export interface AutomationPage { readonly items: readonly AutomationRecord[]; readonly nextCursor: string | null; }
export interface AutomationRunsPage { readonly items: readonly unknown[]; readonly nextCursor: string | null; }

@Injectable()
export class AutomationService {
  constructor(@Inject(AuthorizationService) private readonly authorization: AuthorizationService,@Inject(API_CONFIG) private readonly config: ApiConfig) {}
  templates(session: AuthenticatedSession, tenantId: string): Promise<readonly AutomationTemplate[]> { return this.authorization.authorized(session,tenantId,'automation.read',async({sql}) => (await sql.query<AutomationTemplate>(`SELECT key,category,name,description,preset FROM automation_templates WHERE state='active' ORDER BY category,name`)).rows); }
  /**
   * The approved templates both the automation builder and the campaign wizard
   * pick from, so either key opens the list: someone who drafts campaigns but
   * never touches automations (Operations, Campaign Manager) still needs it.
   */
  whatsappTemplates(session:AuthenticatedSession,tenantId:string):Promise<readonly WhatsAppAutomationTemplate[]>{
    return this.authorization.withPrincipal(session,tenantId,async({sql,principal})=>{
      if (!authorize(principal,'automation.read').allowed) this.authorization.requireResource(principal,'campaign.draft',{});
      const values: unknown[] = [];
      const access = templateAccessPredicate(principal, (value) => { values.push(value); return `$${values.length}`; });
      return (await sql.query<WhatsAppAutomationTemplate>(`SELECT id::text,connection_id::text AS "connectionId",provider_template_id AS "providerTemplateId",template_name AS "templateName",language,category,status,components,variables,last_synced_at::text AS "lastSyncedAt" FROM whatsapp_templates WHERE status='approved' AND ${access} ORDER BY lower(template_name),language,id`,values)).rows;
    });
  }

  list(session: AuthenticatedSession, tenantId: string, query: AutomationListQuery): Promise<AutomationPage> { return this.authorization.authorized(session,tenantId,'automation.read',async({sql}) => {
    const binding = pageBinding(tenantId, query, 'automations'); const codec = new OpaqueCursorCodec(this.config.secrets.idempotencyHash);
    const decoded = decode(codec, query.cursor, binding); const values: unknown[] = []; const add = (value: unknown): string => { values.push(value); return `$${values.length}`; };
    // Archived definitions stay out of the operational default, but a caller
    // that deliberately filters for them can review durable history.
    const terms: string[] = query.state === null ? ["state <> 'archived'"] : [`state = ${add(query.state)}`];
    if (query.search !== null) terms.push(`lower(name) LIKE ${add(`%${escapeLike(query.search.toLowerCase())}%`)} ESCAPE '\\'`);
    const sort = automationSort(query.sort); if (decoded !== null) terms.push(cursorCondition(sort, add(decoded.value), add(decoded.id)));
    const rows = await sql.query<RawAutomation & { cursor_value: string }>(`SELECT ${COLUMNS}, ${sort.cursor} AS cursor_value FROM automations WHERE ${terms.join(' AND ')} ORDER BY ${sort.order} LIMIT ${add(query.limit + 1)}`, values);
    const page = rows.rows.slice(0, query.limit); const last = page.at(-1);
    return { items: page.map(of), nextCursor: rows.rows.length > query.limit && last !== undefined ? codec.encode(binding, { value: last.cursor_value, id: last.id }, 900) : null };
  }); }
  runs(session: AuthenticatedSession, tenantId: string, query: AutomationRunsQuery): Promise<AutomationRunsPage> { return this.authorization.authorized(session,tenantId,'automation.read',async({sql}) => {
    const binding = pageBinding(tenantId, query, 'automation-runs'); const codec = new OpaqueCursorCodec(this.config.secrets.idempotencyHash); const decoded = decode(codec, query.cursor, binding);
    const values: unknown[] = []; const add = (value: unknown): string => { values.push(value); return `$${values.length}`; }; const terms: string[] = [];
    if (decoded !== null) terms.push(`(scheduled_for,id) < (${add(decoded.value)}::timestamptz,${add(decoded.id)}::uuid)`);
    const rows = await sql.query<Record<string, unknown> & { id: string; cursor_value: string }>(`SELECT id::text,automation_id::text,status,mode,scheduled_for,started_at,completed_at,trigger_type,audience_count,queued_count,sent_count,delivered_count,failed_count,skipped_count,error,scheduled_for::text AS cursor_value FROM automation_runs ${terms.length === 0 ? '' : `WHERE ${terms.join(' AND ')}`} ORDER BY scheduled_for DESC,id DESC LIMIT ${add(query.limit + 1)}`, values);
    const page = rows.rows.slice(0, query.limit); const last = page.at(-1); return { items: page.map((row) => { const { cursor_value, ...run } = row; void cursor_value; return run; }), nextCursor: rows.rows.length > query.limit && last !== undefined ? codec.encode(binding, { value: last.cursor_value, id: last.id }, 900) : null };
  }); }
  create(session: AuthenticatedSession, tenantId:string, input:AutomationInput):Promise<AutomationRecord>{ return this.authorization.authorized(session,tenantId,'automation.create',({sql,principal})=>unlessConstraint('automations_name_uq',conflict('automation_exists'),async()=>{ await validateWorkflowTemplateAccess(sql,principal,input.workflow); const rows=await sql.query<RawAutomation>(`INSERT INTO automations(tenant_id,name,description,template_key,workflow,timezone,created_by_membership_id,updated_by_membership_id) VALUES($1,$2,$3,NULL,$4::jsonb,$5,$6,$6) RETURNING ${COLUMNS}`,[tenantId,input.name,input.description,JSON.stringify(input.workflow),input.timezone,principal.membershipId]); return of(requireRow(rows.rows,'automation insert returned no row'));})); }
  async fromTemplate(session:AuthenticatedSession,tenantId:string,key:string,name:string,timezone='UTC'):Promise<AutomationRecord>{ return this.authorization.authorized(session,tenantId,'automation.create',async({sql,principal})=>{ const source=await template(sql,key); await validateWorkflowTemplateAccess(sql,principal,source.preset); return unlessConstraint('automations_name_uq',conflict('automation_exists'),async()=>of(requireRow((await sql.query<RawAutomation>(`INSERT INTO automations(tenant_id,name,description,template_key,workflow,timezone,created_by_membership_id,updated_by_membership_id) VALUES($1,$2,$3,$4,$5::jsonb,$7,$6,$6) RETURNING ${COLUMNS}`,[tenantId,name,source.description,key,JSON.stringify(source.preset),principal.membershipId,timezone])).rows,'automation insert returned no row'))); }); }
  update(session:AuthenticatedSession,tenantId:string,id:string,version:number,input:AutomationInput):Promise<AutomationRecord>{ return this.authorization.authorized(session,tenantId,'automation.edit',async({sql,principal})=>{ await validateWorkflowTemplateAccess(sql,principal,input.workflow); const rows=await sql.query<RawAutomation>(`UPDATE automations SET name=$3,description=$4,workflow=$5::jsonb,timezone=$6,updated_by_membership_id=$7,version=version+1,updated_at=now() WHERE id=$1 AND version=$2 AND state IN ('draft','paused') RETURNING ${COLUMNS}`,[id,version,input.name,input.description,JSON.stringify(input.workflow),input.timezone,principal.membershipId]); return of(versioned(rows.rows)); }); }
  transition(session:AuthenticatedSession,tenantId:string,id:string,version:number,act:'activate'|'pause'|'resume'|'archive'):Promise<AutomationRecord>{ const permission:PermissionKey=act==='activate'||act==='resume'?'automation.activate':'automation.pause'; return this.authorization.authorized(session,tenantId,permission,async({sql,principal})=>{ const existing=await row(sql,id); const next=transition(existing.state,act); if(next==='active') { await validateWorkflowTemplateAccess(sql,principal,existing.workflow); await validateActivation(sql,existing.workflow); } const nextRun=next==='active'?scheduledStart(existing.workflow,existing.timezone):null; const rows=await sql.query<RawAutomation>(`UPDATE automations SET state=$3,activated_by_membership_id=CASE WHEN $3='active' THEN $4 ELSE activated_by_membership_id END,activated_at=CASE WHEN $3='active' THEN now() ELSE activated_at END,next_run_at=$5,version=version+1,updated_at=now() WHERE id=$1 AND version=$2 RETURNING ${COLUMNS}`,[id,version,next,principal.membershipId,nextRun]); const updated=of(versioned(rows.rows));await scheduleQueue(sql,tenantId,id,nextRun);return updated; }); }
  deleteDraft(session: AuthenticatedSession, tenantId: string, id: string, version: number): Promise<{ readonly id: string }> { return this.authorization.authorized(session, tenantId, 'automation.edit', async ({ sql }) => {
    const existing = await rowForUpdate(sql, id);
    if (existing.state !== 'draft') throw new ApiHttpError(409, 'automation_not_deletable_in_state', 'Only a draft automation without execution history can be deleted.');
    if (existing.version !== version) throw conflict('automation_version_conflict');
    const history = await sql.query<{ id: string }>('SELECT id::text FROM automation_runs WHERE automation_id=$1 LIMIT 1', [id]);
    if (history.rows[0] !== undefined) throw new ApiHttpError(409, 'automation_has_execution_history', 'An automation with execution history cannot be deleted.');
    await sql.query('DELETE FROM automation_schedule_queue WHERE tenant_id=$1 AND automation_id=$2', [tenantId, id]);
    const deleted = await sql.query<{ id: string }>("DELETE FROM automations WHERE id=$1 AND version=$2 AND state='draft' RETURNING id::text", [id, version]);
    if (deleted.rows[0] === undefined) throw conflict('automation_version_conflict'); return { id };
  }); }
}
const COLUMNS=`id::text,name,description,template_key,state,workflow,timezone,next_run_at::text,last_run_at::text,version`; const SELECT=`SELECT ${COLUMNS} FROM automations`;
function of(r:RawAutomation):AutomationRecord{return{id:r.id,name:r.name,description:r.description,templateKey:r.template_key,state:r.state,workflow:r.workflow,timezone:r.timezone,nextRunAt:r.next_run_at,lastRunAt:r.last_run_at,version:r.version};}
async function template(sql:SqlExecutor,key:string):Promise<AutomationTemplate>{const r=(await sql.query<AutomationTemplate>(`SELECT key,category,name,description,preset FROM automation_templates WHERE key=$1 AND state='active'`,[key])).rows[0];if(r===undefined)throw new ApiHttpError(404,'resource_not_found','The automation template does not exist.');return r;}
async function row(sql:SqlExecutor,id:string):Promise<RawAutomation>{const r=(await sql.query<RawAutomation>(`${SELECT} WHERE id=$1`,[id])).rows[0];if(r===undefined)throw new ApiHttpError(404,'resource_not_found','The automation does not exist.');return r;}
async function rowForUpdate(sql:SqlExecutor,id:string):Promise<RawAutomation>{const r=(await sql.query<RawAutomation>(`${SELECT} WHERE id=$1 FOR UPDATE`,[id])).rows[0];if(r===undefined)throw new ApiHttpError(404,'resource_not_found','The automation does not exist.');return r;}
function transition(state:AutomationRecord['state'],act:string):AutomationRecord['state']{const key=`${state}:${act}`;const next:Record<string,AutomationRecord['state']>={'draft:activate':'active','paused:resume':'active','active:pause':'paused','draft:archive':'archived','paused:archive':'archived'};const value=next[key];if(value===undefined)throw conflict('automation_transition_refused');return value;}
const UUID_PATTERN=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** The step types the executor can run today; any other is refused at activation rather than failing on every recipient. */
const EXECUTABLE_STEPS:ReadonlySet<string>=new Set(['condition','delay','send_whatsapp_template','add_label','remove_label','update_customer_field']);
function uuid(value:unknown):value is string{return typeof value==='string'&&UUID_PATTERN.test(value);}
function incomplete(message:string):ApiHttpError{return new ApiHttpError(409,'automation_step_incomplete',message);}
/**
 * Everything an active automation needs before its first run: each step is one
 * the executor supports and is fully configured, the resources it names exist
 * and are active, and a label target names its label. Checked here so an
 * operator fixes a draft instead of reading a failure on every recipient.
 */
async function validateActivation(sql:SqlExecutor,workflow:AutomationWorkflow):Promise<void>{
  if(workflow.target.type==='label'&&!uuid(workflow.target.config['labelId']))throw incomplete('Choose the label whose contacts this automation reaches.');
  if(workflow.target.type==='dynamic_audience')await validateAudienceTarget(sql,workflow.target.config['audienceId']);
  for(const step of workflow.steps){
    if(!EXECUTABLE_STEPS.has(step.type))throw new ApiHttpError(409,'automation_action_not_supported',`The ${step.type} step is not available yet. Remove it before activation.`);
    if(step.type==='delay'){const seconds=step.config['seconds'];if(typeof seconds!=='number'||!Number.isInteger(seconds)||seconds<1||seconds>31_536_000)throw incomplete('Set how long the delay step waits.');}
    else if(step.type==='add_label'||step.type==='remove_label'){const labelId=step.config['labelId'];if(!uuid(labelId)||(await sql.query(`SELECT 1 FROM labels WHERE id=$1 AND state='active'`,[labelId])).rows.length===0)throw incomplete('Choose an active label for the label step.');}
    else if(step.type==='update_customer_field'){const fieldId=step.config['fieldId'];if(!uuid(fieldId)||step.config['value']===undefined||(await sql.query(`SELECT 1 FROM custom_fields WHERE id=$1 AND target='contact' AND state='active'`,[fieldId])).rows.length===0)throw incomplete('Choose an active contact field and the value to set.');}
    else if(step.type==='send_whatsapp_template')await validateTemplateStep(sql,step);
  }
}
/** A saved audience target names an active audience that a filter can express exactly. */
async function validateAudienceTarget(sql:SqlExecutor,audienceId:unknown):Promise<void>{
  const saved=uuid(audienceId)?(await sql.query<{conditions:ConditionDocument}>(`SELECT conditions FROM audiences WHERE id=$1 AND state='active'`,[audienceId])).rows[0]:undefined;
  if(saved===undefined||filterFromConditions(saved.conditions)===null)throw incomplete('Choose the saved audience this automation reaches.');
}
/**
 * An approved template, and a source for every one of its variables — the
 * same bindings a broadcast uses, including a field that must still exist.
 */
async function validateTemplateStep(sql:SqlExecutor,step:AutomationStep):Promise<void>{
  const id=step.config['templateId'];
  if(!uuid(id))throw new ApiHttpError(409,'automation_template_required','Choose an approved WhatsApp template before activation.');
  const found=(await sql.query<{components:unknown}>(`SELECT components FROM whatsapp_templates WHERE id=$1 AND status='approved'`,[id])).rows[0];
  if(found===undefined)throw new ApiHttpError(409,'automation_template_unavailable','The selected WhatsApp template is not approved or available.');
  const bindings=parseTemplateBindings(step.config['variableMapping']??{});
  const fields=bindings===null?[]:Object.values(bindings).flatMap((binding)=>binding.source==='field'?[binding.fieldId!]:[]);
  const live=fields.length===0?0:(await sql.query(`SELECT 1 FROM custom_fields WHERE id=ANY($1::uuid[]) AND target='contact' AND state='active'`,[fields])).rows.length;
  if(bindings===null||!bindingsComplete(defineWhatsAppTemplate(found.components),bindings)||live!==new Set(fields).size)throw new ApiHttpError(409,'automation_variables_incomplete','Map every required WhatsApp template variable before activation.');
}
function versioned<T>(rows:readonly T[]):T{const r=rows[0];if(r===undefined)throw conflict('automation_version_conflict');return r;} function conflict(code:string):ApiHttpError{return new ApiHttpError(409,code,'The automation changed or the requested transition is not allowed.');}
/**
 * The first instant an automation should run, or null when it is not scheduled.
 *
 * Written out rather than on one line because one of its guards cannot be
 * reached and that needs to be visible: `validateAutomationWorkflow` already
 * refuses a schedule trigger with no schedule, so by the time a workflow gets
 * here the two always agree. The guard stays because it is the invariant this
 * function depends on, and a future caller that skips validation should get a
 * typed 409 rather than a `TypeError` from inside `nextScheduledAt`.
 */
function scheduledStart(workflow: AutomationWorkflow, timezone: string): Date | null {
  if (workflow.trigger.type !== 'schedule') {
    return null;
  }
  const schedule = workflow.schedule as ScheduleDefinition | undefined;
  /* c8 ignore next 3 -- validateAutomationWorkflow rejects this combination first */
  if (schedule === undefined) {
    throw new ApiHttpError(409, 'automation_schedule_required', 'Configure the schedule before activation.');
  }
  const next = nextScheduledAt(schedule, new Date(), timezone);
  if (next === null) {
    throw new ApiHttpError(409, 'automation_schedule_exhausted', 'The schedule has no future execution time.');
  }
  return next;
}
async function scheduleQueue(sql:SqlExecutor,tenantId:string,id:string,due:Date|null):Promise<void>{if(due===null){await sql.query(`DELETE FROM automation_schedule_queue WHERE tenant_id=$1 AND automation_id=$2`,[tenantId,id]);return;}await sql.query(`INSERT INTO automation_schedule_queue(tenant_id,automation_id,due_at) VALUES($1,$2,$3) ON CONFLICT(tenant_id,automation_id) DO UPDATE SET due_at=excluded.due_at`,[tenantId,id,due]);}
function pageBinding(tenantId: string, query: unknown, sort: string) { const stable = { ...(query as Record<string, unknown>) }; delete stable['cursor']; return { tenantId, filterHash: createHash('sha256').update(JSON.stringify(stable)).digest('hex'), sort }; }
function decode(codec: OpaqueCursorCodec, cursor: string | null, binding: ReturnType<typeof pageBinding>) { if (cursor === null) return null; const result = codec.decode(cursor, binding); if (result.status === 'rejected') throw new ApiHttpError(400, result.code, result.message); return result.after; }
function escapeLike(value: string): string { return value.replace(/[\\%_]/g, '\\$&'); }
function automationSort(sort: AutomationListQuery['sort']) { if (sort === 'name_desc') return { cursor: 'lower(name)', order: 'lower(name) DESC, id DESC', direction: '<' as const }; if (sort === 'updated_desc') return { cursor: 'updated_at::text', order: 'updated_at DESC, id DESC', direction: '<' as const }; return { cursor: 'lower(name)', order: 'lower(name) ASC, id ASC', direction: '>' as const }; }
function cursorCondition(sort: ReturnType<typeof automationSort>, value: string, id: string): string { return sort.direction === '>' ? `(${sort.cursor},id) > (${value},${id}::uuid)` : `(${sort.cursor},id) < (${value},${id}::uuid)`; }

async function validateWorkflowTemplateAccess(sql: SqlExecutor, principal: Principal, workflow: AutomationWorkflow): Promise<void> {
  for (const step of workflow.steps) if (step.type === 'send_whatsapp_template' && uuid(step.config['templateId'])) await requireTemplateAccess(sql,principal,step.config['templateId']);
}
