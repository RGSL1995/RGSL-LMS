export type LASSecurityItem = {
  id: string;
  security_name: string;
  isin: string;
  quantity: number;
  cmp: number;
  market_value: number;
  security_cover: number;
  loan_value: number;
  pledgor_name: string;
  asset_class?: string;
  scrip_code?: string;
  exchange?: string;
  avg_6m_avg?: number | null;
};
