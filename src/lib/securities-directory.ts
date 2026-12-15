export type SecurityRecord = {
  symbol: string;
  companyName: string;
  isin: string;
  exchange?: string;
};

const SECURITIES_DIRECTORY: SecurityRecord[] = [
  { symbol: "RELIANCE", companyName: "Reliance Industries Limited", isin: "INE002A01018", exchange: "NSE" },
  { symbol: "TCS", companyName: "Tata Consultancy Services Limited", isin: "INE467B01029", exchange: "NSE" },
  { symbol: "HDFCBANK", companyName: "HDFC Bank Limited", isin: "INE040A01034", exchange: "NSE" },
  { symbol: "INFY", companyName: "Infosys Limited", isin: "INE009A01021", exchange: "NSE" },
  { symbol: "ICICIBANK", companyName: "ICICI Bank Limited", isin: "INE090A01021", exchange: "NSE" },
  { symbol: "SBIN", companyName: "State Bank of India", isin: "INE062A01020", exchange: "NSE" },
  { symbol: "ORIANA", companyName: "Oriana Power Limited", isin: "INE0OUT01019", exchange: "NSE" },
  { symbol: "GPECO", companyName: "GP Eco Solutions India Limited", isin: "INE0S7E01015", exchange: "NSE" },
  { symbol: "MYMUDRA", companyName: "My Mudra Fincorp Limited", isin: "INE0U1C01015", exchange: "NSE" },
];

export function lookupSecurityByIsin(isin: string): SecurityRecord | undefined {
  const normalized = isin.trim().toUpperCase();
  if (!normalized) return undefined;
  return SECURITIES_DIRECTORY.find((item) => item.isin.toUpperCase() === normalized);
}

export function lookupSecurityByNameOrSymbol(query: string): SecurityRecord | undefined {
  const normalized = query.trim().toUpperCase().replace(/\.NS$|\.BO$/g, "");
  if (!normalized) return undefined;
  return SECURITIES_DIRECTORY.find(
    (item) =>
      item.symbol.toUpperCase() === normalized ||
      item.companyName.toUpperCase().includes(normalized)
  );
}

export function searchSecurities(query: string): SecurityRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return SECURITIES_DIRECTORY.filter(
    (item) =>
      item.symbol.toLowerCase().includes(q) ||
      item.companyName.toLowerCase().includes(q) ||
      item.isin.toLowerCase().includes(q)
  ).slice(0, 10);
}
