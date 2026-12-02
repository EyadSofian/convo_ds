export interface MetaSpendAmount {
  /** In the account's currency units. Null means Meta did not supply complete cost data. */
  readonly cost: number | null;
  readonly delivered: number | null;
}

export interface MetaSpendTemplate extends MetaSpendAmount {
  readonly id: string;
  readonly name: string;
  readonly language: string;
}

export interface MetaSpendAccount {
  readonly id: string;
  readonly name: string;
  readonly currency: string | null;
  readonly total: MetaSpendAmount | null;
  readonly phones: readonly (MetaSpendAmount & { readonly number: string })[];
  readonly templates: readonly MetaSpendTemplate[];
  readonly pricing_status: 'available' | 'unavailable';
  readonly template_status: 'available' | 'insights_disabled' | 'no_templates' | 'partial' | 'unavailable';
}

export interface MetaWhatsAppSpend {
  /** Inclusive UTC calendar days. */
  readonly from: string;
  readonly to: string;
  readonly fetched_at: string;
  readonly accounts: readonly MetaSpendAccount[];
}
