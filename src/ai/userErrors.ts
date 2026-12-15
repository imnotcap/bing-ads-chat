/**
 * What a failed step means – in plain Danish for the user. The assistant gets Microsoft's own
 * message plus a hint (errorHints.ts); the person reading the chat gets this, with the
 * technical message one click away.
 */

const PLAIN: [RegExp, string][] = [
  [/NullRequest|request message is null/i, 'Microsoft kunne ikke læse kaldet: et felt havde forkert navn, type eller værdi.'],
  [/\((105|106)\)|InvalidCredentials|UserIsNotAuthorized/i, 'Microsoft afviste forbindelsen. Tjek Indstillinger → Forbindelser.'],
  [/\((117|207|4204)\)|CallRateExceeded|ConcurrentRequestOverLimit|for mange forespørgsler|\(429\)/i, 'Microsoft bad om en pause (for mange kald på kort tid). Prøv igen om et øjeblik.'],
  [/AdGroupExpired|expired ad group/i, 'Annoncegruppen er udløbet (slutdatoen er passeret), så den kan ikke ændres.'],
  [/\(1542\)|Duplicate|already exists|AlreadyExists/i, 'Det findes allerede – intet nyt blev tilføjet.'],
  [/EntityNotExist|DoesNotExist|InvalidId|does not exist|IdInvalid|Invalid\w*Id\b/i, 'Id’et findes ikke hos Microsoft (slettet eller fra en anden kampagne/konto).'],
  [/LimitReached|LimitExceeded|exceeds the (limit|maximum)|maximum number/i, 'Microsofts grænse er nået (fx højst 20 sitelinks pr. kampagne eller annoncegruppe).'],
  [/BidAmountsLessThanFloorPrice|BidsAmountsGreaterThanCeilingPrice|below the minimum|floor price/i, 'Buddet er uden for det, Microsoft tillader.'],
  [/Editorial|Disapproved|policy/i, 'Microsofts redaktionelle regler afviste teksten.'],
  [/\((400|404)\).*(not found|No HTTP resource)|Microsoft Advertising \(404\)/i, 'Den operation findes ikke i Microsofts API.'],
  [/Microsoft Advertising \(5\d\d\)|InternalError|internal error/i, 'Fejl hos Microsoft. Prøv igen om lidt.'],
  [/Failed to fetch|NetworkError/, 'Ingen forbindelse til Microsoft. Tjek internettet og prøv igen.'],
];

export interface PlainError {
  /** One short Danish sentence. */
  text: string;
  /** Microsoft's own message, when it differs from the text. */
  technical: string | null;
}

/**
 * What reading back after the error showed (see `attempt` in tools/checks.ts) – never hidden
 * behind the plain sentence, and never replaced by an unchecked "nothing was changed".
 */
function withReadBack(text: string, message: string): string {
  // Only our own sentence – not the English hint for the assistant that may follow it.
  const found = /(Genlæst bagefter:[^\n]*|Kunne heller ikke genlæse bagefter[^\n]*)/.exec(message);
  return found ? `${text} ${found[1]}` : text;
}

/** Microsoft's (English) error as a Danish sentence; Danish messages from the app stay as they are. */
export function plainError(message: string): PlainError {
  const m = message.trim();
  for (const [pattern, text] of PLAIN) if (pattern.test(m)) return { text: withReadBack(text, m), technical: m };
  const ms = /^Microsoft Advertising \((\d+)\):\s*(.*)$/s.exec(m);
  if (ms) return { text: withReadBack(`Microsoft afviste kaldet${ms[1] === '400' ? '' : ` (fejl ${ms[1]})`}.`, m), technical: m };
  return { text: m, technical: null };
}

/* ------------------------------------------------------------ labels for raw calls */

const ENTITY: [RegExp, string][] = [
  [/^AdExtensionsAssociations/i, 'udvidelsernes tilknytninger (sitelinks m.m.)'],
  [/^AdExtensionsEditorialReasons/i, 'afvisningsårsager for udvidelser'],
  [/^AdExtension(s|Ids)/i, 'udvidelser (sitelinks m.m.)'],
  [/^CampaignCriterions/i, 'kampagnens målretning'],
  [/^AdGroupCriterions/i, 'annoncegruppens målretning'],
  [/^NegativeKeywords/i, 'negative søgeord'],
  [/^SharedEntit/i, 'delte lister'],
  [/^ListItems/i, 'listeelementer'],
  [/^Campaigns/i, 'kampagner'],
  [/^AdGroups/i, 'annoncegrupper'],
  [/^Keywords/i, 'søgeord'],
  [/^Ads\b|^Ads\//i, 'annoncer'],
  [/^AssetGroups/i, 'asset groups'],
  [/^Audience/i, 'målgrupper'],
  [/^ConversionGoals/i, 'konverteringsmål'],
  [/^UetTags/i, 'UET-tags'],
  [/^Budgets/i, 'budgetter'],
  [/^Labels/i, 'etiketter'],
  [/^BidStrategies/i, 'budstrategier'],
  [/^Media|^Images/i, 'billeder'],
  [/^GenerateReport|^PollGenerateReport/i, 'en rapport'],
];

/** "Microsoft Ads · Læser udvidelsernes tilknytninger" instead of "POST AdExtensionsAssociations/Query". */
export function rawCallLabel(method: string, path: string): string {
  const p = path.replace(/^\/+/, '');
  const what = ENTITY.find(([re]) => re.test(p))?.[1] ?? p.split('/')[0]!;
  const verb = /\/(Query|Search|Get|Find|Poll)|^GenerateReport/i.test(p) || method === 'GET' ? 'Læser' : method === 'DELETE' ? 'Fjerner' : method === 'PUT' ? 'Opdaterer' : /\/Set$/i.test(p) ? 'Tilknytter' : 'Tilføjer';
  return `Microsoft Ads · ${verb} ${what}`;
}
