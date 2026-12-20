import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import {
  loadCachedBtcCandles,
  mergeRealCandlesWithSheetPrices,
} from './btc-price-feed.js';
import type {
  ConfidenceLevel,
  EntityProfile,
  EntityRelation,
  EventSourceRef,
  EventStatus,
  ImpactDirection,
  MarketEventCategory,
  MarketEventNode,
  MarketGraphDataset,
  MarketGraphEdge,
  PricePoint,
} from '../src/types/market-graph.js';
import { normalizeSeverity } from '../src/types/market-graph.js';
import { formatSydneyClock } from '../src/lib/time-format.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');

export const ATTACHED_SPREADSHEET_PATH = path.join(
  APP_ROOT,
  'public',
  'assets',
  'aistudio',
  'Crypto_and_Stock_Market_event_timeline___players_22e005c6'
);

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

export const CANONICAL_ENTITY_PROFILES: EntityProfile[] = [
  // Regulators & Central Banks
  { name: 'Federal Reserve', entityType: 'regulator', role: 'US Central Bank (FOMC)' },
  { name: 'ECB', entityType: 'regulator', role: 'European Central Bank' },
  { name: 'Bank of Japan', entityType: 'regulator', role: 'Japanese Central Bank' },
  { name: 'RBA', entityType: 'regulator', role: 'Reserve Bank of Australia' },
  { name: 'Bank of Russia', entityType: 'regulator', role: 'Russian Central Bank' },
  { name: 'ESMA', entityType: 'regulator', role: 'EU Securities Regulator' },
  { name: 'US OCC', entityType: 'regulator', role: 'US Banking Regulator (GENIUS Act)' },
  { name: 'SEC', entityType: 'regulator', role: 'US Securities Regulator' },
  { name: 'CFTC', entityType: 'regulator', role: 'US Derivatives Regulator' },
  { name: 'NSA / CISA / ONCD', entityType: 'regulator', role: 'US Cyber & Cryptography Agencies' },
  { name: 'Australian Treasury / ATO', entityType: 'regulator', role: 'Australian Tax & Crypto Policy' },
  { name: 'US Treasury', entityType: 'regulator', role: 'US Sovereign Debt & Auctions' },
  { name: 'US BLS', entityType: 'regulator', role: 'US Macro Data (CPI / Payrolls)' },
  { name: 'US Senate / Congress', entityType: 'regulator', role: 'US Legislative Oversight' },

  // Key People & Analysts
  { name: 'Jensen Huang', entityType: 'person', role: 'Nvidia President & CEO' },
  { name: 'Colette Kress', entityType: 'person', role: 'Nvidia CFO / Interim CEO' },
  { name: 'Christine Lagarde', entityType: 'person', role: 'ECB President (exiting Feb 2027)' },
  { name: 'Piero Cipollone', entityType: 'person', role: 'ECB Executive Board (Digital Euro)' },
  { name: 'Christopher Waller', entityType: 'person', role: 'Federal Reserve Governor' },
  { name: 'John Williams', entityType: 'person', role: 'NY Fed President' },
  { name: 'Elon Musk', entityType: 'person', role: 'CEO, Tesla & SpaceX' },
  { name: 'Bret Johnsen', entityType: 'person', role: 'SpaceX CFO' },
  { name: 'Michael Saylor', entityType: 'person', role: 'Executive Chairman, Strategy (MSTR)' },
  { name: 'Dan Roberts', entityType: 'person', role: 'OpenAI Scientist' },
  { name: 'Martin Shkreli', entityType: 'person', role: 'Market Commentator (P=BQP Rumor)' },
  { name: 'Geoff Kendrick', entityType: 'person', role: 'Standard Chartered Head of Digital Assets' },
  { name: 'Matt Corallo', entityType: 'person', role: 'Bitcoin Core Developer' },
  { name: 'Tom Lee', entityType: 'person', role: 'Fundstrat Research' },
  { name: 'Joe Consorti', entityType: 'person', role: 'Market Analyst' },
  { name: 'Bish (Stormrake)', entityType: 'person', role: 'Crypto Broker / Analyst' },
  { name: 'Felix Prehn', entityType: 'person', role: 'Market Commentator' },
  { name: 'Elizabeth Warren', entityType: 'person', role: 'US Senator' },

  // Organisations, Exchanges & Market Players
  { name: 'Nvidia', entityType: 'organisation', role: 'AI Semiconductors (NVDA)' },
  { name: 'Anthropic', entityType: 'organisation', role: 'Frontier AI Lab (Nasdaq: ANT)' },
  { name: 'OpenAI', entityType: 'organisation', role: 'Frontier AI Lab' },
  { name: 'Oracle', entityType: 'organisation', role: 'Cloud & AI Infrastructure (ORCL)' },
  { name: 'Tesla', entityType: 'organisation', role: 'EV & Robotics (TSLA)' },
  { name: 'SpaceX', entityType: 'organisation', role: 'Aerospace & Starlink (SPCX)' },
  { name: 'Broadcom', entityType: 'organisation', role: 'AI Semiconductors (AVGO)' },
  { name: 'Micron', entityType: 'organisation', role: 'HBM Memory (MU)' },
  { name: 'Intel', entityType: 'organisation', role: 'Semiconductors & Foundry (INTC)' },
  { name: 'Binance', entityType: 'organisation', role: 'Crypto Exchange' },
  { name: 'Coinbase', entityType: 'organisation', role: 'US Crypto Exchange' },
  { name: 'Deribit', entityType: 'organisation', role: 'Crypto Options Exchange' },
  { name: 'Hyperliquid', entityType: 'organisation', role: 'Perpetuals DEX' },
  { name: 'North Korea (Lazarus)', entityType: 'organisation', role: 'TraderTraitor State Hackers' },
  { name: 'BlackRock IBIT', entityType: 'organisation', role: 'Spot Bitcoin ETF' },
  { name: 'Strategy (MSTR)', entityType: 'organisation', role: 'Corporate BTC Treasury' },
  { name: 'Metaplanet', entityType: 'organisation', role: 'Corporate BTC Treasury (Japan)' },
  { name: 'MARA Holdings', entityType: 'organisation', role: 'Bitcoin Miner / AI HPC' },
  { name: 'MSCI', entityType: 'organisation', role: 'Global Equity Index Provider' },
  { name: 'Project Faro', entityType: 'organisation', role: '21-Bank USD Stablecoin Consortium' },
  { name: 'Qivalis', entityType: 'organisation', role: '37-Bank European Euro Stablecoin' },
  { name: 'Ripple (RLUSD)', entityType: 'organisation', role: 'Payments & Stablecoin Issuer' },
  { name: 'JPMorgan Kinexys', entityType: 'organisation', role: 'Bank Deposit Token Rail' },
  { name: 'Stripe / Bridge', entityType: 'organisation', role: 'Open USD (OUSD) Payments Rail' },
  { name: 'Visa', entityType: 'organisation', role: 'Global Card & Stablecoin Settlement' },
  { name: 'Standard Chartered', entityType: 'organisation', role: 'Global Bank & Digital Asset Research' },
  { name: 'Tether (USDT)', entityType: 'organisation', role: 'USD Stablecoin Issuer' },
  { name: 'Circle (USDC)', entityType: 'organisation', role: 'Regulated Stablecoin Issuer' },
  { name: 'Bitcoin Core', entityType: 'organisation', role: 'Bitcoin Protocol Developers' },
  { name: 'Ethereum Foundation', entityType: 'organisation', role: 'Ethereum Research & PQC Devnets' },
  { name: 'CME Group', entityType: 'organisation', role: 'Derivatives & Metals Clearinghouse' },
  { name: 'France (Sovereign)', entityType: 'organisation', role: 'French OAT Bond Market & Budget' },
  { name: 'Leveraged Longs', entityType: 'market_group', role: 'Derivatives Long Traders' },
  { name: 'Spot ETF Flows', entityType: 'market_group', role: 'US Spot BTC & ETH ETF Investors' },
];

export const SEED_ENTITY_RELATIONS: EntityRelation[] = [
  { id: 'er-huang-nvda', sourceEntity: 'Jensen Huang', targetEntity: 'Nvidia', type: 'affiliated_with', label: 'Founder, President & CEO (resigned Nov 12, reinstated Nov 23)' },
  { id: 'er-kress-nvda', sourceEntity: 'Colette Kress', targetEntity: 'Nvidia', type: 'affiliated_with', label: 'CFO & Interim CEO during Nov 2026 transition' },
  { id: 'er-lagarde-ecb', sourceEntity: 'Christine Lagarde', targetEntity: 'ECB', type: 'affiliated_with', label: 'President (announced Feb 2027 departure)' },
  { id: 'er-cipollone-ecb', sourceEntity: 'Piero Cipollone', targetEntity: 'ECB', type: 'affiliated_with', label: 'Executive Board lead on Digital Euro' },
  { id: 'er-waller-fed', sourceEntity: 'Christopher Waller', targetEntity: 'Federal Reserve', type: 'affiliated_with', label: 'Fed Governor pushing hawkish 50bp option' },
  { id: 'er-williams-fed', sourceEntity: 'John Williams', targetEntity: 'Federal Reserve', type: 'affiliated_with', label: 'NY Fed President' },
  { id: 'er-musk-tesla', sourceEntity: 'Elon Musk', targetEntity: 'Tesla', type: 'affiliated_with', label: 'CEO & Major Shareholder' },
  { id: 'er-musk-spacex', sourceEntity: 'Elon Musk', targetEntity: 'SpaceX', type: 'affiliated_with', label: 'Founder & CEO (~6.4B locked shares)' },
  { id: 'er-johnsen-spacex', sourceEntity: 'Bret Johnsen', targetEntity: 'SpaceX', type: 'affiliated_with', label: 'CFO speaking at Wells Fargo TMT Summit' },
  { id: 'er-tesla-spacex', sourceEntity: 'Tesla', targetEntity: 'SpaceX', type: 'collaborates_with', label: 'Special committees negotiating potential merger' },
  { id: 'er-saylor-mstr', sourceEntity: 'Michael Saylor', targetEntity: 'Strategy (MSTR)', type: 'affiliated_with', label: 'Executive Chairman & BTC treasury architect' },
  { id: 'er-msci-mstr', sourceEntity: 'MSCI', targetEntity: 'Strategy (MSTR)', type: 'competes_with', label: 'Removed MSTR & Metaplanet from global indexes' },
  { id: 'er-msci-meta', sourceEntity: 'MSCI', targetEntity: 'Metaplanet', type: 'competes_with', label: 'Removed from global equity indexes effective Dec 1' },
  { id: 'er-oracle-openai', sourceEntity: 'Oracle', targetEntity: 'OpenAI', type: 'collaborates_with', label: 'Major cloud infrastructure customer & funding exposure' },
  { id: 'er-nvda-openai', sourceEntity: 'Nvidia', targetEntity: 'OpenAI', type: 'collaborates_with', label: 'Core AI compute supplier affected by revenue outlook' },
  { id: 'er-roberts-openai', sourceEntity: 'Dan Roberts', targetEntity: 'OpenAI', type: 'affiliated_with', label: 'Research scientist who denied P=BQP rumor' },
  { id: 'er-shkreli-openai', sourceEntity: 'Martin Shkreli', targetEntity: 'OpenAI', type: 'acquaintance_of', label: 'Circulated unverified P=BQP rumor triggering $41.6k crash' },
  { id: 'er-kendrick-sc', sourceEntity: 'Geoff Kendrick', targetEntity: 'Standard Chartered', type: 'affiliated_with', label: 'Head of Digital Assets Research (cut BTC targets)' },
  { id: 'er-sc-ripple', sourceEntity: 'Standard Chartered', targetEntity: 'Ripple (RLUSD)', type: 'collaborates_with', label: 'RLUSD institutional custody & LMAX collateral partner' },
  { id: 'er-corallo-btc', sourceEntity: 'Matt Corallo', targetEntity: 'Bitcoin Core', type: 'affiliated_with', label: 'Co-authoring Jan 2027 post-quantum signature proposals' },
  { id: 'er-faro-usdt', sourceEntity: 'Project Faro', targetEntity: 'Tether (USDT)', type: 'competes_with', label: '21-bank USD stablecoin competing against USDT/USDC' },
  { id: 'er-faro-usdc', sourceEntity: 'Project Faro', targetEntity: 'Circle (USDC)', type: 'competes_with', label: 'Bank-owned G7 stablecoin rail vs USDC' },
  { id: 'er-qivalis-usdt', sourceEntity: 'Qivalis', targetEntity: 'Tether (USDT)', type: 'competes_with', label: '37-bank euro stablecoin benefiting from ESMA USDT wind-down' },
  { id: 'er-stripe-visa', sourceEntity: 'Stripe / Bridge', targetEntity: 'Visa', type: 'collaborates_with', label: 'Open USD (OUSD) stablecoin payment rail partners' },
  { id: 'er-jpm-faro', sourceEntity: 'JPMorgan Kinexys', targetEntity: 'Project Faro', type: 'competes_with', label: 'Deposit tokens (JPMD) competing with bank consortium stablecoins' },
  { id: 'er-lazarus-binance', sourceEntity: 'North Korea (Lazarus)', targetEntity: 'Binance', type: 'competes_with', label: 'Attributed $6.3B hot wallet exploit (Oct 29, 2026)' },
  { id: 'er-ibit-etf', sourceEntity: 'BlackRock IBIT', targetEntity: 'Spot ETF Flows', type: 'affiliated_with', label: 'Dominant driver of Nov–Dec 2026 ETF outflows' },
  { id: 'er-lee-anthropic', sourceEntity: 'Tom Lee', targetEntity: 'Anthropic', type: 'acquaintance_of', label: 'Proposed crypto-to-Anthropic-IPO liquidity drain thesis' },
  { id: 'er-consorti-anthropic', sourceEntity: 'Joe Consorti', targetEntity: 'Anthropic', type: 'acquaintance_of', label: 'Tracked IPO-drain & SpaceX-analogue bottom thesis' },
  { id: 'er-warren-sec', sourceEntity: 'Elizabeth Warren', targetEntity: 'SEC', type: 'acquaintance_of', label: 'Pushing SEC to scrap Regulation Crypto exemptions' },
  { id: 'er-esma-usdt', sourceEntity: 'ESMA', targetEntity: 'Tether (USDT)', type: 'competes_with', label: 'Mandated EU wind-down of non-MiCA stablecoins by Jan 8, 2027' },
  { id: 'er-ecb-france', sourceEntity: 'ECB', targetEntity: 'France (Sovereign)', type: 'acquaintance_of', label: 'FSR flagged French OAT fiscal stress (174bp spread)' },
];

const ENTITY_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'Federal Reserve', regex: /\b(federal reserve|fomc|fed\b|ny fed|fedwatch|warsh)\b/i },
  { name: 'Christopher Waller', regex: /\bwaller\b/i },
  { name: 'John Williams', regex: /\bwilliams\b/i },
  { name: 'ECB', regex: /\b(ecb|european central bank)\b/i },
  { name: 'Christine Lagarde', regex: /\blagarde\b/i },
  { name: 'Piero Cipollone', regex: /\bcipollone\b/i },
  { name: 'Bank of Japan', regex: /\b(bank of japan|boj)\b/i },
  { name: 'RBA', regex: /\b(rba|reserve bank of australia|bullock)\b/i },
  { name: 'Bank of Russia', regex: /\b(bank of russia|moex|moscow exchange)\b/i },
  { name: 'ESMA', regex: /\besma\b/i },
  { name: 'US OCC', regex: /\b(occ|genius act)\b/i },
  { name: 'SEC', regex: /\bsec\b/i },
  { name: 'CFTC', regex: /\bcftc\b/i },
  { name: 'NSA / CISA / ONCD', regex: /\b(nsa|cisa|oncd|homeland security)\b/i },
  { name: 'Australian Treasury / ATO', regex: /\b(australian treasury|ato|dcrr|carf)\b/i },
  { name: 'US Treasury', regex: /\b(us treasury|treasury auctions|10-year treasury|treasury yield)\b/i },
  { name: 'US BLS', regex: /\b(bls|payrolls|cpi|ppi|pce|jolts|ism)\b/i },
  { name: 'US Senate / Congress', regex: /\b(senate|congress|midterms|clarity act|warren|van hollen|house homeland)\b/i },
  { name: 'Elizabeth Warren', regex: /\bwarren\b/i },
  { name: 'Nvidia', regex: /\b(nvidia|nvda)\b/i },
  { name: 'Jensen Huang', regex: /\b(jensen huang|huang)\b/i },
  { name: 'Colette Kress', regex: /\bcolette kress\b/i },
  { name: 'Anthropic', regex: /\b(anthropic|claude|\bant\b)\b/i },
  { name: 'OpenAI', regex: /\bopenai\b/i },
  { name: 'Dan Roberts', regex: /\bdan roberts\b/i },
  { name: 'Martin Shkreli', regex: /\bshkreli\b/i },
  { name: 'Oracle', regex: /\b(oracle|orcl)\b/i },
  { name: 'Tesla', regex: /\b(tesla|tsla)\b/i },
  { name: 'SpaceX', regex: /\b(spacex|spcx)\b/i },
  { name: 'Elon Musk', regex: /\bmusk\b/i },
  { name: 'Bret Johnsen', regex: /\bbret johnsen\b/i },
  { name: 'Broadcom', regex: /\b(broadcom|avgo)\b/i },
  { name: 'Micron', regex: /\b(micron|\bmu\b)\b/i },
  { name: 'Intel', regex: /\b(intel|intc)\b/i },
  { name: 'Binance', regex: /\bbinance\b/i },
  { name: 'Coinbase', regex: /\bcoinbase\b/i },
  { name: 'Deribit', regex: /\bderibit\b/i },
  { name: 'Hyperliquid', regex: /\b(hyperliquid|\bhype\b)\b/i },
  { name: 'North Korea (Lazarus)', regex: /\b(north korea|lazarus|tradertraitor|dprk)\b/i },
  { name: 'BlackRock IBIT', regex: /\b(blackrock|ibit)\b/i },
  { name: 'Strategy (MSTR)', regex: /\b(strategy|mstr|saylor)\b/i },
  { name: 'Michael Saylor', regex: /\bsaylor\b/i },
  { name: 'Metaplanet', regex: /\bmetaplanet\b/i },
  { name: 'MARA Holdings', regex: /\bmara\b/i },
  { name: 'MSCI', regex: /\bmsci\b/i },
  { name: 'Project Faro', regex: /\b(project faro|21-bank|bank consortium)\b/i },
  { name: 'Qivalis', regex: /\b(qivalis|eurqi)\b/i },
  { name: 'Ripple (RLUSD)', regex: /\b(ripple|rlusd)\b/i },
  { name: 'JPMorgan Kinexys', regex: /\b(jpmorgan|kinexys|jpm coin|jpmd)\b/i },
  { name: 'Stripe / Bridge', regex: /\b(stripe|bridge|ousd)\b/i },
  { name: 'Visa', regex: /\bvisa\b/i },
  { name: 'Standard Chartered', regex: /\bstandard chartered\b/i },
  { name: 'Geoff Kendrick', regex: /\b(geoff kendrick|kendrick)\b/i },
  { name: 'Tether (USDT)', regex: /\b(tether|usdt)\b/i },
  { name: 'Circle (USDC)', regex: /\b(circle|usdc)\b/i },
  { name: 'Bitcoin Core', regex: /\b(bitcoin core|matt corallo)\b/i },
  { name: 'Matt Corallo', regex: /\bmatt corallo\b/i },
  { name: 'Ethereum Foundation', regex: /\b(ethereum|pq-devnet)\b/i },
  { name: 'CME Group', regex: /\bcme\b/i },
  { name: 'France (Sovereign)', regex: /\b(france|french|oat|lecornu|fitch.*france)\b/i },
  { name: 'Tom Lee', regex: /\btom lee\b/i },
  { name: 'Joe Consorti', regex: /\bjoe consorti\b/i },
  { name: 'Bish (Stormrake)', regex: /\b(bish|stormrake)\b/i },
  { name: 'Felix Prehn', regex: /\bfelix prehn\b/i },
  { name: 'Leveraged Longs', regex: /\b(liquidat|leveraged long|short squeeze)\b/i },
  { name: 'Spot ETF Flows', regex: /\b(etf|ibit|fbtc|farside)\b/i },
];

export function parseSpreadsheetDateTime(raw: string): { date: string; timestampMs: number } | null {
  const s = String(raw || '').trim();
  if (!s) return null;

  // Match e.g. "Thu 10 Sep 2026 12:15", "Tue 01 Sep 2026 ~08:00", "Fri 27 Nov 2026 (date only)"
  const match = s.match(/(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})(?:.*?(\d{1,2}):(\d{2}))?/i);
  if (match) {
    const day = Number(match[1]);
    const month = MONTHS[match[2]!.toLowerCase()] ?? 0;
    const year = Number(match[3]);
    const hour = match[4] ? Number(match[4]) : 12;
    const minute = match[5] ? Number(match[5]) : 0;
    const ms = Date.UTC(year, month, day, hour, minute, 0);
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return { date: iso, timestampMs: ms };
  }

  // Fallback ISO date
  const isoMatch = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const ms = Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]), 12, 0, 0);
    return { date: isoMatch[0], timestampMs: ms };
  }

  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) {
    return { date: new Date(parsed).toISOString().slice(0, 10), timestampMs: parsed };
  }
  return null;
}

export function normalizeCategory(raw: string): MarketEventCategory {
  const c = String(raw || '').trim().toLowerCase();
  const map: Record<string, MarketEventCategory> = {
    'macro-fed': 'macro-fed',
    'macro-europe': 'macro-europe',
    'macro-geopolitics': 'macro-geopolitics',
    'market-liquidation': 'market-liquidation',
    'etf-flows': 'etf-flows',
    'on-chain-whale': 'on-chain-whale',
    derivatives: 'derivatives',
    'payments-rails': 'payments-rails',
    'policy-regulation': 'policy-regulation',
    regulation: 'policy-regulation',
    'exchange-rules': 'exchange-rules',
    'security-regulation': 'security-regulation',
    hack: 'hack',
    banking: 'banking',
    stocks: 'stocks',
    ipo: 'ipo',
    corporate: 'corporate',
    politics: 'politics',
    'token-unlocks': 'token-unlocks',
  };
  if (map[c]) return map[c]!;
  if (c.includes('etf')) return 'etf-flows';
  if (c.includes('hack')) return 'hack';
  if (c.includes('macro')) return 'macro-fed';
  if (c.includes('liquid')) return 'market-liquidation';
  if (c.includes('reg') || c.includes('policy')) return 'policy-regulation';
  if (c.includes('stock')) return 'stocks';
  if (c.includes('ipo')) return 'ipo';
  return 'macro-fed';
}

function parsePct(raw: unknown): number | null {
  const s = String(raw ?? '').trim().replace(/[−–]/g, '-').replace(/%/g, '');
  if (!s || s === '—' || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function parsePrice(raw: unknown): number | null {
  const s = String(raw ?? '').trim().replace(/[$,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function detectStatus(eventText: string): EventStatus {
  const trimmed = eventText.trim();
  if (/^(RED FLAG\s*-\s*)?SCHEDULED:/i.test(trimmed)) return 'scheduled';
  if (/^WATCH\b/i.test(trimmed)) return 'watch';
  if (/^ESTIMATED:/i.test(trimmed)) return 'estimated';
  if (/^HYPOTHESIS\b/i.test(trimmed)) return 'hypothesis';
  return 'occurred';
}

function parseConfidence(raw: string): { level: ConfidenceLevel; note?: string } {
  const s = String(raw || '').trim();
  const lower = s.toLowerCase();
  let level: ConfidenceLevel = 'reported';
  if (lower.startsWith('fact')) level = 'fact';
  else if (lower.startsWith('speculat')) level = 'speculation';
  else level = 'reported';
  const note = s.length > level.length + 1 ? s : undefined;
  return { level, note };
}

function extractShortLabel(eventText: string, actorRaw: string): string {
  const cleaned = eventText
    .replace(/^(RED FLAG\s*-\s*)?(SCHEDULED|WATCH(\s*\([^)]+\))?|ESTIMATED|HYPOTHESIS(\s*\([^)]+\))?):\s*/i, '')
    .replace(/^\[(EU|FR|AU|CH)\]\s*/i, '')
    .trim();

  // Take first clause before colon, semicolon, or em-dash if crisp
  const firstPart = cleaned.split(/[;—]|,\s+(?:about|the|after|taking|which)/)[0]!.trim();
  if (firstPart.length <= 42) return firstPart;

  const trimmed = firstPart.slice(0, 40).replace(/\s+\S*$/, '');
  return trimmed.length >= 16 ? `${trimmed}…` : `${actorRaw.slice(0, 26)} event`;
}

function extractSources(primaryUrl: string, moreSources: string): EventSourceRef[] {
  const refs: EventSourceRef[] = [];
  const seen = new Set<string>();
  const addRaw = (chunk: string) => {
    const trimmed = chunk.trim();
    if (!trimmed) return;
    const urlMatch = trimmed.match(/https?:\/\/[^\s|;)]+/i);
    if (urlMatch) {
      const url = urlMatch[0];
      if (seen.has(url)) return;
      seen.add(url);
      let host = url;
      try {
        host = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        // Keep raw
      }
      refs.push({ title: host, url });
    } else if (!seen.has(trimmed)) {
      seen.add(trimmed);
      refs.push({ title: trimmed });
    }
  };

  addRaw(primaryUrl);
  for (const part of String(moreSources || '').split(/[;|]/)) {
    addRaw(part);
  }
  return refs.slice(0, 6);
}

function extractEntities(eventText: string, actorRaw: string, benefitsRaw: string): string[] {
  const combined = `${actorRaw} ${eventText} ${benefitsRaw}`;
  const found: string[] = [];
  const seen = new Set<string>();
  for (const p of ENTITY_PATTERNS) {
    if (p.regex.test(combined) && !seen.has(p.name)) {
      seen.add(p.name);
      found.push(p.name);
    }
  }
  if (found.length === 0 && actorRaw.trim() && actorRaw.trim() !== '—' && actorRaw.trim() !== 'Market') {
    const firstActor = actorRaw.split(/[/,;]/)[0]?.trim();
    if (firstActor) found.push(firstActor);
  }
  return found.slice(0, 6);
}

function detectCommentary(
  eventText: string,
  actorRaw: string,
  confidence: ConfidenceLevel,
  status: EventStatus,
  move1h: number | null,
  move24h: number | null
): boolean {
  const lower = `${eventText} ${actorRaw}`.toLowerCase();
  const abs24 = Math.abs(move24h ?? 0);
  const abs1 = Math.abs(move1h ?? 0);

  // Never hide massive real-time shocks even if speculation-triggered (e.g. Shkreli $41.6k crash)
  if (abs24 >= 6 || abs1 >= 3 || /41,679|nsa\/cisa|6\.3b|1\.48b|shkreli|dan roberts/.test(lower)) {
    return false;
  }

  // Explicitly commentary / watch / hypothesis / analyst chatter / routine summary rows
  if (status === 'hypothesis' || status === 'watch') return true;
  if (
    /\b(tom lee|joe consorti|bish|stormrake|felix prehn|week close \(cross-asset\)|stablecoins \(defillama|weekly bitcoin update|pattern, not|unproven|analysts note|commentary|recap|date only)\b/i.test(
      lower
    )
  ) {
    return true;
  }
  if (confidence === 'speculation' && abs24 < 3.5 && abs1 < 1.5) return true;
  if (/^scheduled:/i.test(eventText.trim()) && !/fomc|cpi|pce|boj|ecb|spacex.*lockup|genius act|esma|pq-devnet|homeland security|msci|tariff|payrolls/i.test(lower)) {
    return true;
  }

  return false;
}

function inferImpactAndSeverity(
  move1h: number | null,
  move24h: number | null,
  category: MarketEventCategory,
  eventText: string,
  benefits: string,
  isCommentary: boolean
): { impactDirection: ImpactDirection; severity: 1 | 2 | 3 | 4 | 5 } {
  const text = `${eventText} ${benefits}`.toLowerCase();

  let impactDirection: ImpactDirection = 'mixed';
  if (move24h !== null && Math.abs(move24h) >= 1.0) {
    impactDirection = move24h < 0 ? 'negative' : 'positive';
  } else if (move1h !== null && Math.abs(move1h) >= 0.7) {
    impactDirection = move1h < 0 ? 'negative' : 'positive';
  } else if (
    /crash|drain|hack|outflow|liquidat|plunge|rout|reject|hike|red flag|bearish|sell|cuts|slips|breaks below|warning|crisis/.test(
      text
    )
  ) {
    impactDirection = 'negative';
  } else if (/inflow|reinstat|bounce|approv|relief|climb|reclaim|jump|squeeze|denies/.test(text)) {
    impactDirection = 'positive';
  }

  const abs24 = Math.abs(move24h ?? 0);
  const abs1 = Math.abs(move1h ?? 0);
  let sev = 2;

  if (
    abs24 >= 7.5 ||
    abs1 >= 3.5 ||
    /red flag|largest capitulation|6\.3b|41,679|50,730|81\.3b|nsa\/cisa|dan roberts|jensen huang resigns|reinstates jensen huang|fomc meeting \(8–9 dec\)|180-day ipo lockup|genius act.*take effect/.test(
      text
    )
  ) {
    sev = 5;
  } else if (
    abs24 >= 4.0 ||
    abs1 >= 1.8 ||
    category === 'hack' ||
    category === 'security-regulation' ||
    /msci.*exit|msci confirms|wall st rout|541\.1m|535\.7m|metaplanet.*sale|oracle.*openai|payrolls|october pce|oct cpi|homeland security|pq-devnet|esma deadline/.test(
      text
    )
  ) {
    sev = 4;
  } else if (
    abs24 >= 2.2 ||
    abs1 >= 1.0 ||
    /fomc|ecb|boj|rba|etf|anthropic|nvidia|tether.*4\.0b|stablecoin supply/.test(text)
  ) {
    sev = 3;
  }

  if (isCommentary && sev < 4) {
    sev = 1;
  }

  return { impactDirection, severity: sev as 1 | 2 | 3 | 4 | 5 };
}

function buildCuratedCausalEdges(events: readonly MarketEventNode[]): MarketGraphEdge[] {
  const find = (pattern: RegExp, datePrefix?: string): MarketEventNode | undefined =>
    events.find(
      (e) =>
        (!datePrefix || e.date.startsWith(datePrefix)) &&
        pattern.test(`${e.title} ${e.summary} ${e.actorRaw}`)
    );

  const pairs: Array<{
    source: MarketEventNode | undefined;
    target: MarketEventNode | undefined;
    type: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
    label: string;
    strength: 1 | 2 | 3;
  }> = [
    // 1. European & US Stablecoin Regulatory Wave
    {
      source: find(/Project Faro.*expands/i, '2026-09'),
      target: find(/Project Faro.*270M/i, '2026-11'),
      type: 'preceded',
      label: '21-bank stablecoin consortium advanced to $270M commitment',
      strength: 2,
    },
    {
      source: find(/Project Faro.*270M/i, '2026-11'),
      target: find(/Project Faro bank USD stablecoin launch/i, '2027-03'),
      type: 'preceded',
      label: 'Funding commitment sets up H1 2027 bank stablecoin launch',
      strength: 2,
    },
    {
      source: find(/ESMA opinion.*non-MiCA/i, '2026-10'),
      target: find(/ESMA deadline.*wound down/i, '2027-01'),
      type: 'triggered',
      label: 'ESMA directive mandates full EU USDT wind-down by 8 Jan 2027',
      strength: 3,
    },
    {
      source: find(/Qivalis.*Dutch central bank/i, '2026-10'),
      target: find(/ESMA register adds Qivalis/i, '2026-11'),
      type: 'preceded',
      label: 'EMI authorisation enabled EURqi white paper registration',
      strength: 2,
    },
    {
      source: find(/OCC issues its final GENIUS Act rule/i, '2026-10'),
      target: find(/GENIUS Act and the OCC.*take effect/i, '2027-01'),
      type: 'triggered',
      label: 'Final OCC rule activates criminal ban on unlicensed USD stablecoins',
      strength: 3,
    },

    // 2. Late Oct Binance Hack & Stablecoin/ETF Liquidity Drain
    {
      source: find(/Binance hot wallets drained/i, '2026-10'),
      target: find(/12-session ETF outflow run begins/i, '2026-10'),
      type: 'triggered',
      label: '$6.3B exploit + Intel rout kicked off 12 straight days of BTC ETF outflows',
      strength: 3,
    },
    {
      source: find(/Binance hot wallets drained/i, '2026-10'),
      target: find(/Tether redeems \(burns\) \$4\.0B/i, '2026-11'),
      type: 'amplified',
      label: 'Post-hack risk aversion accelerated $4B USDT redemptions out of crypto',
      strength: 2,
    },
    {
      source: find(/Tether redeems \(burns\) \$4\.0B/i, '2026-11'),
      target: find(/stablecoin supply.*14B in a month/i, '2026-11'),
      type: 'amplified',
      label: 'Compounded steepest monthly stablecoin liquidity drain in 4+ years',
      strength: 3,
    },
    {
      source: find(/Binance hot wallets drained/i, '2026-10'),
      target: find(/Binance hackers moved 74,880 ETH/i, '2026-11'),
      type: 'preceded',
      label: 'Lazarus began laundering stolen ETH via THORChain into BTC',
      strength: 2,
    },

    // 3. Macro Rate-Hike Shock + Anthropic IPO + Nvidia Crisis -> Mid-Nov Crash
    {
      source: find(/US Oct CPI \+0\.4%.*Waller/i, '2026-11'),
      target: find(/US dollar index hits a 19-month high/i, '2026-11'),
      type: 'triggered',
      label: 'Hot CPI & Waller 50bp hike signal pushed 10Y yield >5% and DXY to 19m high',
      strength: 3,
    },
    {
      source: find(/Anthropic launches IPO roadshow/i, '2026-11-10'),
      target: find(/Anthropic prices record IPO.*81\.3B/i, '2026-11'),
      type: 'preceded',
      label: '7x oversubscribed roadshow upsized record $81.3B equity raise',
      strength: 3,
    },
    {
      source: find(/MSCI confirms Strategy \(MSTR\)/i, '2026-11'),
      target: find(/Strategy's MSCI exit took effect/i, '2026-12'),
      type: 'triggered',
      label: 'Index removal forced ~$2.8B passive selling into Nov 30 close',
      strength: 3,
    },
    {
      source: find(/Nvidia CEO Jensen Huang resigns/i, '2026-11'),
      target: find(/All-crypto liquidations.*1\.5–1\.6B/i, '2026-11'),
      type: 'amplified',
      label: 'NVDA -12% shock combined with 5% yields to break BTC below $70k',
      strength: 3,
    },
    {
      source: find(/All-crypto liquidations.*1\.5–1\.6B/i, '2026-11'),
      target: find(/BTC breaks \$65,000.*211M/i, '2026-11'),
      type: 'triggered',
      label: 'Weekend thin order books turned deleveraging into a $211M/min cascade',
      strength: 3,
    },
    {
      source: find(/BTC breaks \$65,000.*211M/i, '2026-11'),
      target: find(/BTC low 61,946/i, '2026-11'),
      type: 'triggered',
      label: 'Stop cascades drove Coinbase BTC down to $61,946 weekend low',
      strength: 3,
    },
    {
      source: find(/Fed Governor Waller on CNBC/i, '2026-11-18'),
      target: find(/BlackRock IBIT.*541\.1M/i, '2026-11'),
      type: 'amplified',
      label: 'Hawkish 50bp shock warning coincided with record IBIT single-day outflow',
      strength: 3,
    },
    {
      source: find(/Anthropic prices record IPO.*81\.3B/i, '2026-11'),
      target: find(/Anthropic \(ANT\) first-day close \$97\.17/i, '2026-11'),
      type: 'preceded',
      label: 'Record $81.3B share float soaked up cash into a volatile debut',
      strength: 2,
    },
    {
      source: find(/BlackRock IBIT.*541\.1M/i, '2026-11'),
      target: find(/BTC breaks below \$60,000/i, '2026-11-20'),
      type: 'triggered',
      label: 'Record ETF outflows + equity issuance pressure cracked $60k support',
      strength: 3,
    },
    {
      source: find(/BTC breaks below \$60,000/i, '2026-11-20'),
      target: find(/Wall St rout: Nasdaq/i, '2026-11-20'),
      type: 'amplified',
      label: 'Simultaneous AI-tech rout (-5.3% Nasdaq) dragged BTC to $57,655',
      strength: 3,
    },
    {
      source: find(/Nvidia board unanimously reinstates Jensen Huang/i, '2026-11'),
      target: find(/Wall St rout: Nasdaq/i, '2026-11-20'),
      type: 'mitigated',
      label: 'NVDA +30% premarket bounce squeezed $377M shorts and lifted BTC back to $64k',
      strength: 3,
    },
    {
      source: find(/October PCE rose 3\.8%/i, '2026-11-25'),
      target: find(/CME FedWatch prices a 25bp Fed hike/i, '2026-11-25'),
      type: 'triggered',
      label: 'Hot 3.3% core PCE locked in ~95% odds of a December Fed rate hike',
      strength: 3,
    },
    {
      source: find(/Deribit monthly expiry.*112,300 BTC/i, '2026-11-27'),
      target: find(/BTC drops ~\$3,000 in about 30 minutes/i, '2026-11-27'),
      type: 'amplified',
      label: 'Post-expiry dealer hedge unwind amplified $3k intraday air pocket',
      strength: 2,
    },

    // 4. Dec 2026 Quantum Cryptography Scare + OpenAI/Nvidia Rout -> $41.6k Crash
    {
      source: find(/Anthropic publishes four theoretical lattice/i, '2026-12'),
      target: find(/NSA\/CISA\/ONCD joint statement/i, '2026-12-03'),
      type: 'preceded',
      label: 'Frontier AI cryptography breakthroughs triggered federal PQC acceleration alert',
      strength: 3,
    },
    {
      source: find(/NSA\/CISA\/ONCD joint statement/i, '2026-12-03'),
      target: find(/Liquidation cascade.*1\.48B BTC/i, '2026-12-03'),
      type: 'triggered',
      label: 'Post-quantum headline sparked $1.48B liquidations & record $4B capitulation',
      strength: 3,
    },
    {
      source: find(/NSA\/CISA\/ONCD joint statement/i, '2026-12-03'),
      target: find(/Bitcoin Core developers.*post-quantum/i, '2026-12-03'),
      type: 'triggered',
      label: 'Prompted Bitcoin Core devs to commit to Jan 2027 PQC signature proposals',
      strength: 2,
    },
    {
      source: find(/NSA\/CISA\/ONCD joint statement/i, '2026-12-03'),
      target: find(/Standard Chartered \(Geoff Kendrick\) cuts/i, '2026-12-04'),
      type: 'triggered',
      label: 'Accelerated AI/quantum risks led Standard Chartered to halve 2027–30 BTC targets',
      strength: 3,
    },
    {
      source: find(/Liquidation cascade.*1\.48B BTC/i, '2026-12-03'),
      target: find(/Metaplanet.*staged sale.*15%/i, '2026-12-04'),
      type: 'amplified',
      label: 'Drawdown pressured corporate BTC treasuries; Metaplanet authorised 15% sale',
      strength: 2,
    },
    {
      source: find(/Oracle \(ORCL\) fell 6\.2%.*OpenAI/i, '2026-12-04'),
      target: find(/iShares Semiconductor ETF \(SOXX\) was down 7\.3%/i, '2026-12-04'),
      type: 'triggered',
      label: 'OpenAI revenue miss + Nvidia 10-Q delay triggered -7.3% semiconductor rout',
      strength: 3,
    },
    {
      source: find(/Standard Chartered \(Geoff Kendrick\) cuts/i, '2026-12-04'),
      target: find(/BTC crashes.*41,679.*Martin Shkreli/i, '2026-12-04'),
      type: 'amplified',
      label: 'Raw quantum anxiety made thin Friday-evening books snap on P=BQP rumor ($3.62B liqs)',
      strength: 3,
    },
    {
      source: find(/OpenAI scientist Dan Roberts denies/i, '2026-12-04'),
      target: find(/BTC crashes.*41,679.*Martin Shkreli/i, '2026-12-04'),
      type: 'mitigated',
      label: 'Official OpenAI denial halted panic after $41.6k low, enabling bounce to $44k',
      strength: 3,
    },

    // 5. Upcoming Dec 2026 Risk Clusters
    {
      source: find(/SpaceX \(SPCX\) final 180-day IPO lockup/i, '2026-12'),
      target: find(/SpaceX \(SPCX\) CFO Bret Johnsen/i, '2026-12'),
      type: 'amplified',
      label: 'CFO conference remarks land the exact evening $105–111B lockup expires',
      strength: 2,
    },
    {
      source: find(/CME FedWatch prices a 25bp Fed hike/i, '2026-11-25'),
      target: find(/FOMC meeting \(8–9 Dec\)/i, '2026-12-09'),
      type: 'preceded',
      label: '95%+ priced hike makes dot plot and Warsh press conference the real swing factor',
      strength: 3,
    },
    {
      source: find(/FOMC meeting \(8–9 Dec\)/i, '2026-12-09'),
      target: find(/BLS Consumer Price Index for November 2026/i, '2026-12-10'),
      type: 'preceded',
      label: 'Nov CPI prints 18 hours after FOMC decision, testing Jan/Mar hike odds',
      strength: 3,
    },
    {
      source: find(/NSA\/CISA\/ONCD joint statement/i, '2026-12-03'),
      target: find(/US House Homeland Security cyber subcommittee/i, '2026-12-10'),
      type: 'preceded',
      label: 'Congressional hearing on Frontier AI & Encryption Risks re-tests quantum headline risk',
      strength: 2,
    },
    {
      source: find(/Lagarde announces she will leave/i, '2026-10-29'),
      target: find(/Lagarde steps down as ECB President/i, '2027-02'),
      type: 'preceded',
      label: 'Early exit sets succession timeline ahead of French presidential election',
      strength: 2,
    },
    {
      source: find(/French 10-year bond stress peaks/i, '2026-10'),
      target: find(/French National Assembly rejects the 2027 budget/i, '2026-11'),
      type: 'amplified',
      label: 'Fiscal gridlock deepened French sovereign stress & ECB warning',
      strength: 2,
    },
  ];

  const edges: MarketGraphEdge[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    if (!p.source || !p.target || p.source.id === p.target.id) continue;
    const key = `${p.source.id}->${p.target.id}:${p.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      id: `edge-curated-${i + 1}`,
      source: p.source.id,
      target: p.target.id,
      type: p.type,
      label: p.label,
      strength: p.strength,
    });
  }
  return edges;
}

export function parseEventsSheetRows(
  rows: Record<string, unknown>[],
  addedBy: 'sheet' | 'import' = 'sheet'
): { events: MarketEventNode[]; prices: PricePoint[] } {
  const events: MarketEventNode[] = [];
  const priceByTs = new Map<number, PricePoint>();

  const getCol = (
    row: Record<string, unknown>,
    matchers: string[],
    exclude: string[] = []
  ): string => {
    // Pass 1: exact header match
    for (const [k, v] of Object.entries(row)) {
      const lk = k.toLowerCase().trim();
      if (exclude.some((ex) => lk.includes(ex))) continue;
      if (matchers.some((m) => lk === m)) {
        const s = String(v ?? '').trim();
        if (s) return s;
      }
    }
    // Pass 2: substring header match
    for (const [k, v] of Object.entries(row)) {
      const lk = k.toLowerCase().trim();
      if (exclude.some((ex) => lk.includes(ex))) continue;
      if (matchers.some((m) => lk.includes(m))) {
        const s = String(v ?? '').trim();
        if (s) return s;
      }
    }
    return '';
  };

  rows.forEach((row, idx) => {
    const eventText = getCol(row, ['event', 'title', 'headline', 'description']);
    const utcRaw = getCol(row, ['date/time (utc)', 'utc', 'date', 'timestamp']);
    const aedtRaw = getCol(row, ['date/time (aedt', 'aedt']);
    const etRaw = getCol(row, ['date/time (us eastern', 'eastern', 'new york']);
    if (!eventText || !utcRaw) return;

    const parsedDate = parseSpreadsheetDateTime(utcRaw) ?? parseSpreadsheetDateTime(aedtRaw);
    if (!parsedDate) return;

    const rawCategory = getCol(row, ['category', 'type', 'theme']) || 'macro-fed';
    const category = normalizeCategory(rawCategory);
    const actorRaw = getCol(row, ['actor / player', 'actor', 'player', 'entities']) || 'Market';
    const whoBenefits = getCol(row, ['who benefits', 'competing solution', 'mechanism', 'impact']) || '—';
    const btcPrice = parsePrice(getCol(row, ['btc price', 'coinbase', 'price'], ['move']));
    const move1h = parsePct(getCol(row, ['btc move after 1h', 'move after 1h', 'move 1h', '1h delta'], ['price', 'coinbase']));
    const move24h = parsePct(getCol(row, ['btc move after 24h', 'move after 24h', 'move 24h', '24h delta'], ['price', 'coinbase']));
    const primarySource = getCol(row, ['source link', 'source', 'url'], ['more']);
    const moreSources = getCol(row, ['more sources', 'additional sources']);
    const confRaw = getCol(row, ['confidence', 'reliability']) || 'reported';

    const status = detectStatus(eventText);
    const { level: confidence, note: confidenceNote } = parseConfidence(confRaw);
    const isCommentary = detectCommentary(eventText, actorRaw, confidence, status, move1h, move24h);
    const { impactDirection, severity } = inferImpactAndSeverity(
      move1h,
      move24h,
      category,
      eventText,
      whoBenefits,
      isCommentary
    );
    const entities = extractEntities(eventText, actorRaw, whoBenefits);
    const sources = extractSources(primarySource, moreSources);
    const shortLabel = extractShortLabel(eventText, actorRaw);

    const id = `evt-${parsedDate.date.replace(/-/g, '')}-${String(idx + 1).padStart(3, '0')}`;

    events.push({
      id,
      kind: 'event',
      title: shortLabel,
      shortLabel,
      date: parsedDate.date,
      timestampMs: parsedDate.timestampMs,
      displayTimeUtc: utcRaw,
      displayTimeAedt: formatSydneyClock(parsedDate.timestampMs),
      displayTimeEt: etRaw || utcRaw,
      status,
      confidence,
      confidenceNote,
      category,
      rawCategory,
      impactDirection,
      severity: normalizeSeverity(severity),
      btcPriceAtTime: btcPrice,
      btcMove1hPct: move1h,
      btcMove24hPct: move24h,
      actorRaw,
      summary: eventText,
      whoBenefits: whoBenefits === '—' ? '' : whoBenefits,
      isCommentary,
      perceivedImpactPathway: whoBenefits === '—' ? '' : whoBenefits,
      actorSkews: [],
      priceMoves: [],
      entities,
      sources,
      addedBy,
      createdAt: new Date().toISOString(),
    });

    if (btcPrice !== null && btcPrice > 1000) {
      priceByTs.set(parsedDate.timestampMs, {
        date: parsedDate.date,
        timestampMs: parsedDate.timestampMs,
        btc: btcPrice,
        eventId: id,
        label: shortLabel,
      });
    }
  });

  events.sort((a, b) => a.timestampMs - b.timestampMs);
  const prices = Array.from(priceByTs.values()).sort((a, b) => a.timestampMs - b.timestampMs);
  return { events, prices };
}

export function buildSeedDataset(): MarketGraphDataset {
  let events: MarketEventNode[] = [];
  let sheetPrices: PricePoint[] = [];
  let sourceName = 'Crypto and Stock Market Event Timeline & Players (Sep 2026 – Jan 2028)';

  if (fs.existsSync(ATTACHED_SPREADSHEET_PATH)) {
    const raw = fs.readFileSync(ATTACHED_SPREADSHEET_PATH, 'utf8');
    const wb = XLSX.read(raw, { type: 'string' });
    const firstSheet = wb.Sheets[wb.SheetNames[0]!];
    if (firstSheet) {
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
        defval: '',
        raw: false,
      });
      const parsed = parseEventsSheetRows(rows, 'sheet');
      events = parsed.events;
      sheetPrices = parsed.prices;
    }
  } else {
    sourceName = 'No spreadsheet attached';
  }

  const cachedCandles = loadCachedBtcCandles();
  const prices =
    cachedCandles.length > 0
      ? mergeRealCandlesWithSheetPrices(cachedCandles, sheetPrices)
      : sheetPrices;

  const edges = buildCuratedCausalEdges(events);

  return {
    version: 3,
    updatedAt: new Date().toISOString(),
    events,
    edges,
    entityProfiles: CANONICAL_ENTITY_PROFILES,
    entityRelations: SEED_ENTITY_RELATIONS,
    prices,
    sync: {
      sourceName,
      feedUrl: null,
      autoRefreshMinutes: 60,
      lastSyncedAt: new Date().toISOString(),
      lastSyncStatus: 'ok',
      lastSyncMessage: `Loaded ${events.length} events & ${prices.length} Coinbase BTC price points`,
    },
  };
}
