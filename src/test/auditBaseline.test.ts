// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  attributionFamily,
  cadence,
  dec,
  caveatsOf,
  compareConversions,
  compareHours,
  compareImpressionShare,
  compareNetworks,
  compareQuality,
  compareSchedules,
  compareTimeZones,
  deviceMix,
  emptyHours,
  googleOnlyChannels,
  mergeCampaigns,
  sampleSize,
  wastedPlacements,
  worstLevel,
  type CampaignBaseline,
  type ConversionDef,
} from '@/features/audit/baseline';
import { campaignsFromReports, goalDef } from '@/features/audit/bingBaseline';
import { applyOp, parseOp, ACCOUNT_AUDIT_ID, MAX_CAVEATS } from '@/features/audit/ops';
import { GoogleAdsReader, readGoogleBaseline, type FetchLike } from '../../cloudflare/src/googleAds';

const conv = (over: Partial<ConversionDef> = {}): ConversionDef => ({
  name: 'Køb',
  active: true,
  category: 'Purchase',
  counted: true,
  countType: 'all',
  clickWindowDays: 30,
  viewWindowDays: 1,
  attribution: 'LastClick',
  value: 'variable',
  defaultValue: null,
  tracking: 'RecordingConversions',
  recent: null,
  ...over,
});

const seg = (spend: number, revenue: number, clicks = 100, conversions = 10) => ({ impressions: clicks * 10, clicks, spend, conversions, revenue });

describe('time zones', () => {
  it('sees Copenhagen in Microsoft and Copenhagen in Google as the same', () => {
    expect(compareTimeZones('BrusselsCopenhagenMadridParis', 'Europe/Copenhagen').level).toBe('ok');
    // Berlin keeps the same clock all year.
    expect(compareTimeZones('AmsterdamBerlinBernRomeStockholmVienna', 'Europe/Copenhagen').level).toBe('ok');
  });

  it('flags a different clock as a caveat', () => {
    const f = compareTimeZones('GreenwichMeanTimeDublinEdinburghLisbonLondon', 'Europe/Copenhagen');
    expect(f.level).toBe('issue');
    expect(f.caveat).toBe(true);
  });

  it('says so when a zone is unknown or missing', () => {
    expect(compareTimeZones('SomethingElse', 'Europe/Copenhagen').level).toBe('info');
    expect(compareTimeZones('', 'Europe/Copenhagen').level).toBe('info');
  });
});

describe('conversions', () => {
  it('pairs actions by name and finds nothing when they are set up alike', () => {
    const r = compareConversions([conv({ name: 'Purchase' })], [conv({ name: 'purchase', attribution: 'GOOGLE_ADS_LAST_CLICK' })]);
    expect(r.pairs).toHaveLength(1);
    expect(r.pairs[0]!.findings).toEqual([{ level: 'ok', title: 'Ens opsætning' }]);
  });

  it('finds the differences that make the numbers unlike', () => {
    const r = compareConversions(
      [conv({ clickWindowDays: 7, countType: 'unique', value: 'fixed', defaultValue: 100, tracking: 'TagUnverified', counted: false })],
      [conv({ attribution: 'DATA_DRIVEN' })],
    );
    const titles = r.pairs[0]!.findings.map((f) => f.title);
    expect(titles).toEqual(['Tæller ikke med begge steder', 'Forskelligt klikvindue', 'Tælles forskelligt', 'Forskellig attribution', 'Værdien sættes forskelligt', 'Sporingen i Microsoft']);
    // Microsoft counts nothing at all.
    expect(r.findings[0]!.title).toMatch(/intet aktivt konverteringsmål/);
  });

  it('names a counted Google action that Microsoft does not measure', () => {
    const r = compareConversions([conv({ name: 'Køb' })], [conv({ name: 'Køb' }), conv({ name: 'Nyhedsbrev tilmelding', category: 'Signup' })]);
    const missing = r.pairs.find((p) => p.google?.name === 'Nyhedsbrev tilmelding')!;
    expect(missing.microsoft).toBeNull();
    expect(missing.findings[0]!.level).toBe('issue');
    expect(r.findings.some((f) => f.title === 'Forskelligt antal handlinger tæller med')).toBe(true);
  });

  it('flags a UET tag that is not active and a Google action that recorded nothing', () => {
    const r = compareConversions([conv()], [conv({ recent: 0 })], [{ name: 'Shop', status: 'Unverified' }]);
    expect(r.findings.map((f) => f.title)).toContain('UET-tagget "Shop" er ikke bekræftet');
    expect(r.pairs[0]!.findings.map((f) => f.title)).toContain('Ingen konverteringer i Google i perioden');
  });

  it('sees Microsoft’s last touch as Google’s last click – and data-driven as different', () => {
    const titles = (ms: string, g: string) => compareConversions([conv({ attribution: ms })], [conv({ attribution: g })]).pairs[0]!.findings.map((f) => f.title);
    expect(titles('LastTouch', 'GOOGLE_ADS_LAST_CLICK')).toEqual(['Ens opsætning']);
    expect(titles('LastClick', 'LAST_CLICK')).toEqual(['Ens opsætning']);
    expect(titles('LastTouch', 'GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN')).toEqual(['Forskellig attribution']);
    expect(titles('LastTouch', 'GOOGLE_SEARCH_ATTRIBUTION_LINEAR')).toEqual(['Forskellig attribution']);
    expect(attributionFamily('Default')).toBe('last');
    expect(attributionFamily('DATA_DRIVEN')).toBe(attributionFamily('GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN'));
  });

  it('writes numbers with a decimal comma', () => {
    expect(dec(1.1666, 2)).toBe('1,17');
    const f = compareNetworks({ id: '1', networks: { search: seg(800, 4000), partners: seg(200, 234) }, devices: {} }, undefined);
    expect(f[0]!.detail).toContain('ROAS 1,17 mod 5,00');
  });

  it('ignores paused actions', () => {
    expect(compareConversions([conv({ active: false })], [conv()]).pairs[0]!.microsoft).toBeNull();
  });
});

describe('networks and placements', () => {
  const ms: CampaignBaseline = { id: '1', networks: { search: seg(800, 4000), partners: seg(200, 200) }, devices: {}, settings: { partners: true, audience: null } };
  const g: CampaignBaseline = { id: '9', networks: { search: seg(1000, 6000) }, devices: {}, settings: { partners: false, audience: true } };

  it('shows the share off the search engine and whether it pays', () => {
    const f = compareNetworks(ms, g);
    expect(f[0]!.title).toBe('Microsoft: 20 % af omkostningen er uden for søgemaskinen');
    expect(f[0]!.level).toBe('warn');
    expect(f.map((x) => x.title)).toContain('Søgepartnere er ikke slået ens til');
    expect(f.map((x) => x.title)).toContain('Google viser også på Display-netværket');
  });

  it('lists the placements that cost without converting, the most costly first', () => {
    const p = (publisher: string, spend: number, conversions: number) => ({ campaignId: '1', publisher, impressions: 1, clicks: 1, spend, conversions, revenue: 0 });
    const list = wastedPlacements([p('a.com', 60, 0), p('b.com', 500, 0), p('c.com', 900, 2), p('d.com', 10, 0)]);
    expect(list.map((x) => x.publisher)).toEqual(['b.com', 'a.com']);
  });
});

describe('devices, schedule and hours', () => {
  it('finds Microsoft computer-heavy, an excluded device and a device that does much worse', () => {
    const ms: CampaignBaseline = { id: '1', networks: {}, devices: { computer: seg(500, 2500, 70), mobile: seg(500, 400, 30) }, deviceAdjust: { tablet: -100 } };
    const g: CampaignBaseline = { id: '9', networks: {}, devices: { computer: seg(300, 1500, 30), mobile: seg(600, 3000, 60), tablet: seg(100, 500, 10) } };
    const { rows, findings } = deviceMix(ms, g);
    expect(rows[0]!.microsoft.clickShare).toBeCloseTo(0.7);
    const titles = findings.map((f) => f.title);
    expect(titles[0]).toMatch(/mere computer-tung \(70 % mod 30 %/);
    expect(titles).toContain('Tablet er udelukket i Microsoft, men ikke i Google');
    expect(titles.some((t) => t.startsWith('Mobil: ROAS 0,80'))).toBe(true);
  });

  it('compares the schedules quarter-hour by quarter-hour; empty = always', () => {
    expect(compareSchedules([], [])[0]!.title).toMatch(/Ingen annonceplan/);
    const weekdays = (['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const).map((day) => ({ day, from: 6, to: 23.75, adjustment: 0 }));
    const f = compareSchedules(weekdays, weekdays.map((s) => (s.day === 'sunday' ? { ...s, to: 22 } : s)));
    expect(f).toEqual([{ level: 'warn', title: 'Annonceplanen er ikke ens søndag', detail: 'Microsoft: 06:00–23:45 · Google: 06:00–22:00.' }]);
    expect(compareSchedules(null, [])).toEqual([]);
  });

  it('names the hours Google converts in and Microsoft gets no clicks', () => {
    const ms = emptyHours();
    const g = emptyHours();
    for (let h = 8; h < 20; h++) ms.clicks[h] = 10;
    for (let h = 8; h < 23; h++) g.conversions[h] = 1;
    expect(compareHours(ms, g)[0]!.title).toBe('Microsoft får næsten ingen klik kl. 20, 21, 22');
    // Too little data says nothing.
    expect(compareHours(emptyHours(), g)).toEqual([]);
  });
});

describe('unit economics and data enough', () => {
  it('reads impression share lost to budget and rank', () => {
    const f = compareImpressionShare({ share: 0.3, lostBudget: 0.25, lostRank: 0.45 }, { share: 0.7, lostBudget: 0, lostRank: 0.3 });
    expect(f.map((x) => x.title)).toEqual(['Microsoft mister 25 % af visningerne på budget', 'Microsoft mister 45 % af visningerne på rangering', 'Lavere visningsandel i Microsoft (30 % mod 70 %)']);
  });

  it('compares quality score and counts weak Google ads', () => {
    expect(compareQuality(5, 7.5, { POOR: 1, AVERAGE: 2, GOOD: 3 }).map((x) => x.title)).toEqual(['Lavere kvalitetsscore i Microsoft (5,0 mod 7,5)', '3 af Googles annoncer har svag annoncestyrke']);
    expect(compareQuality(null, null)).toEqual([]);
  });

  it('warns when there is too little data to conclude', () => {
    expect(sampleSize(seg(100, 100, 40, 1), seg(100, 100, 500, 50))!.detail).toMatch(/^Microsoft har 40 klik i perioden/);
    expect(sampleSize(seg(100, 100, 400, 20), seg(100, 100, 500, 50))).toBeNull();
  });

  it('collects caveats once, and the worst level', () => {
    const f = [
      { level: 'info' as const, title: 'a', caveat: true },
      { level: 'warn' as const, title: 'a', caveat: true },
      { level: 'issue' as const, title: 'b' },
    ];
    expect(caveatsOf(f).map((x) => x.title)).toEqual(['a']);
    expect(worstLevel(f)).toBe('issue');
    expect(worstLevel([])).toBe('ok');
  });

  it('names Google campaign kinds Microsoft has no like of', () => {
    const f = googleOnlyChannels([
      { channel: 'VIDEO', status: 'ENABLED', metrics: { spend: 300, conversions: 1 } },
      { channel: 'VIDEO', status: 'PAUSED', metrics: { spend: 0, conversions: 0 } },
      { channel: 'SEARCH', status: 'ENABLED', metrics: { spend: 900, conversions: 9 } },
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]!.title).toBe('Google har 1 YouTube/Video-kampagne, som Microsoft ikke har en pendant til');
  });

  it('adds the campaigns up for the account', () => {
    const h = emptyHours();
    h.clicks[9] = 5;
    const all = mergeCampaigns([
      { id: '1', networks: { search: seg(10, 20) }, devices: { mobile: seg(10, 20) }, hours: h },
      { id: '2', networks: { search: seg(5, 5) }, devices: {}, hours: h },
    ]);
    expect(all.networks.search!.spend).toBe(15);
    expect(all.hours!.clicks[9]).toBe(10);
  });
});

describe('cadence', () => {
  const DAY = 86_400_000;
  it('is due monthly after 30 days and quarterly after 91, counted from the last step', () => {
    const steps = { match: { at: 0 }, followup: { at: 10 * DAY } };
    expect(cadence(steps, false, 50 * DAY)).toBeNull();
    const c = cadence(steps, true, 45 * DAY)!;
    expect(c.finishedAt).toBe(10 * DAY);
    expect(c.monthlyDue).toBe(true);
    expect(c.quarterlyDue).toBe(false);
    expect(cadence(steps, true, 101 * DAY)!.quarterlyDue).toBe(true);
  });
});

describe('Microsoft’s side', () => {
  it('turns a conversion goal into the shared shape', () => {
    expect(
      goalDef({
        id: '1',
        name: 'Køb',
        status: 'Active',
        category: 'Purchase',
        countType: 'Unique',
        clickWindowMinutes: 43200,
        viewWindowMinutes: 1440,
        attribution: 'Default',
        excludeFromBidding: false,
        revenueType: 'VariableValue',
        revenueValue: 1,
        trackingStatus: 'RecordingConversions',
      }),
    ).toMatchObject({ counted: true, countType: 'unique', clickWindowDays: 30, viewWindowDays: 1, attribution: 'LastClick', value: 'variable' });
  });

  it('builds campaigns from the network, device, hour, share and keyword reports', () => {
    const [c] = campaignsFromReports({
      network: [
        { campaignId: '5', network: 'Microsoft sites and select traffic', spend: 80, clicks: 8 },
        { campaignId: '5', network: 'Syndicated search partners', spend: 20, clicks: 2 },
      ],
      device: [{ campaignId: '5', device: 'Computer', clicks: 7 }],
      hour: [
        { campaignId: '5', hour: 9, clicks: 3 },
        { campaignId: '5', hour: 24, clicks: 99 },
      ],
      share: [{ campaignId: '5', impressionShare: 42, lostToBudget: 10, lostToRank: 30 }],
      keyword: [
        { campaignId: '5', qualityScore: 8, impressions: 300 },
        { campaignId: '5', qualityScore: 4, impressions: 100 },
      ],
    });
    expect(c!.networks.search!.spend).toBe(80);
    expect(c!.networks.partners!.spend).toBe(20);
    expect(c!.devices.computer!.clicks).toBe(7);
    expect(c!.hours!.clicks[9]).toBe(3);
    expect(c!.impressionShare).toEqual({ share: 0.42, lostBudget: 0.1, lostRank: 0.3 });
    expect(c!.qualityScore).toBe(7);
  });
});

describe('Google’s side (read only)', () => {
  const fake = (rules: [RegExp, unknown[]][], fail: RegExp | null = null) => {
    const queries: string[] = [];
    const fetchFn: FetchLike = async (_, init) => {
      const q = (JSON.parse(String(init!.body)) as { query: string }).query;
      queries.push(q);
      if (fail?.test(q)) return Response.json([{ error: { code: 400, message: 'bad field', status: 'INVALID_ARGUMENT' } }], { status: 400 });
      return Response.json([{ results: rules.find(([re]) => re.test(q))?.[1] ?? [] }]);
    };
    return { reader: new GoogleAdsReader(fetchFn, async () => 't', { customerId: '1234567890' }), queries };
  };
  const account = { customerId: '1234567890', name: 'Shop', currency: 'DKK', timeZone: 'Europe/Copenhagen' };

  it('reads conversions, networks, devices, hours, share, quality, schedule and device adjustments', async () => {
    const { reader, queries } = fake([
      [
        /FROM conversion_action/,
        [
          {
            conversionAction: {
              name: 'Køb',
              status: 'ENABLED',
              category: 'PURCHASE',
              primaryForGoal: true,
              includeInConversionsMetric: true,
              countingType: 'MANY_PER_CLICK',
              clickThroughLookbackWindowDays: '30',
              viewThroughLookbackWindowDays: '1',
              attributionModelSettings: { attributionModel: 'GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN' },
              valueSettings: { alwaysUseDefaultValue: false, defaultValue: 1 },
            },
          },
        ],
      ],
      [/segments.conversion_action_name/, [{ segments: { conversionActionName: 'Køb' }, metrics: { allConversions: 12 } }]],
      [/network_settings/, [{ campaign: { id: '9', networkSettings: { targetSearchNetwork: true, targetContentNetwork: false } } }]],
      [
        /segments.ad_network_type/,
        [
          { campaign: { id: '9' }, segments: { adNetworkType: 'SEARCH' }, metrics: { clicks: '10', costMicros: '50000000', conversions: 2, conversionsValue: 300 } },
          { campaign: { id: '9' }, segments: { adNetworkType: 'SEARCH_PARTNERS' }, metrics: { clicks: '2', costMicros: '10000000', conversions: 0, conversionsValue: 0 } },
        ],
      ],
      [/segments.device/, [{ campaign: { id: '9' }, segments: { device: 'MOBILE' }, metrics: { clicks: '7', costMicros: '1000000' } }]],
      [/segments.hour/, [{ campaign: { id: '9' }, segments: { hour: 14 }, metrics: { clicks: '4', costMicros: '2000000', conversions: 1 } }]],
      [/search_impression_share/, [{ campaign: { id: '9' }, metrics: { searchImpressionShare: 0.5, searchBudgetLostImpressionShare: 0.1, searchRankLostImpressionShare: 0.4 } }]],
      [/FROM keyword_view/, [{ campaign: { id: '9' }, adGroupCriterion: { qualityInfo: { qualityScore: 6 } }, metrics: { impressions: '10' } }]],
      [/ad_strength/, [{ campaign: { id: '9' }, adGroupAd: { adStrength: 'GOOD' } }]],
      [
        /FROM campaign_criterion/,
        [
          { campaign: { id: '9' }, campaignCriterion: { type: 'DEVICE', bidModifier: 0, device: { type: 'TABLET' } } },
          { campaign: { id: '9' }, campaignCriterion: { type: 'DEVICE', bidModifier: 1.2, device: { type: 'MOBILE' } } },
          { campaign: { id: '9' }, campaignCriterion: { type: 'AD_SCHEDULE', adSchedule: { dayOfWeek: 'MONDAY', startHour: 8, startMinute: 'THIRTY', endHour: 22, endMinute: 'ZERO' } } },
        ],
      ],
    ]);
    const b = await readGoogleBaseline(reader, account, '2026-11-01', '2026-11-30');
    // Only SELECTs went out, the conversion actions first and alone.
    expect(queries.every((q) => q.startsWith('SELECT'))).toBe(true);
    expect(queries[0]).toContain('FROM conversion_action');
    expect(b.timeZone).toBe('Europe/Copenhagen');
    expect(b.missing).toBeUndefined();
    expect(b.conversions[0]).toMatchObject({ name: 'Køb', counted: true, countType: 'all', clickWindowDays: 30, viewWindowDays: 1, value: 'variable', recent: 12 });
    const c = b.campaigns.find((x) => x.id === '9')!;
    expect(c.settings).toEqual({ partners: true, audience: false });
    expect(c.networks.search!.spend).toBe(50);
    expect(c.networks.partners!.spend).toBe(10);
    expect(c.devices.mobile!.clicks).toBe(7);
    expect(c.hours!.conversions[14]).toBe(1);
    expect(c.impressionShare).toEqual({ share: 0.5, lostBudget: 0.1, lostRank: 0.4 });
    expect(c.qualityScore).toBe(6);
    expect(c.adStrength).toEqual({ GOOD: 1 });
    expect(c.deviceAdjust).toEqual({ tablet: -100, mobile: 20 });
    expect(c.schedule).toEqual([{ day: 'monday', from: 8.5, to: 22, adjustment: 0 }]);
  });

  it('names a part Google refuses and still returns the rest', async () => {
    const { reader } = fake([[/segments.device/, [{ campaign: { id: '9' }, segments: { device: 'DESKTOP' }, metrics: { clicks: '3' } }]]], /FROM keyword_view/);
    const b = await readGoogleBaseline(reader, account, '2026-11-01', '2026-11-30');
    expect(b.missing).toEqual(['kvalitetsscore']);
    expect(b.campaigns[0]!.devices.computer!.clicks).toBe(3);
  });
});

describe('caveats are stored with the audit', () => {
  it('checks a caveat before it is stored', () => {
    expect(parseOp({ type: 'caveat', bingId: ACCOUNT_AUDIT_ID, id: 'abc123', text: 'Google har længere budhistorik' })).toEqual({ type: 'caveat', bingId: '0', id: 'abc123', text: 'Google har længere budhistorik' });
    expect(parseOp({ type: 'caveat', bingId: '1', id: 'x', text: 'a' })).toBe('Ugyldigt id.');
    expect(parseOp({ type: 'caveat', bingId: '1', id: 'abc123', text: '  ' })).toBe('Forbeholdet mangler.');
    expect(parseOp({ type: 'caveat', bingId: '1', id: 'abc123', text: 'x'.repeat(501) })).toMatch(/højst være 500 tegn/);
    expect(parseOp({ type: 'uncaveat', bingId: '1', id: 'ABC123' })).toBe('Ugyldigt id.');
  });

  it('adds, replaces and removes caveats – and keeps at most the newest 40', () => {
    let a = applyOp(undefined, { type: 'caveat', bingId: '1', id: 'aaaaaa', text: ' Tidszone ' }, 'Ann', 1);
    expect(a.caveats).toEqual([{ id: 'aaaaaa', text: 'Tidszone', by: 'Ann', at: 1 }]);
    a = applyOp(a, { type: 'caveat', bingId: '1', id: 'aaaaaa', text: 'Tidszone (rettet)' }, 'Bo', 2);
    expect(a.caveats).toEqual([{ id: 'aaaaaa', text: 'Tidszone (rettet)', by: 'Bo', at: 2 }]);
    a = applyOp(a, { type: 'uncaveat', bingId: '1', id: 'aaaaaa' }, 'Bo', 3);
    expect(a.caveats).toBeUndefined();
    for (let i = 0; i < MAX_CAVEATS + 5; i++) a = applyOp(a, { type: 'caveat', bingId: '1', id: `id${String(i).padStart(4, '0')}`, text: `n${i}` }, 'A', i);
    expect(a.caveats).toHaveLength(MAX_CAVEATS);
    expect(a.caveats![0]!.text).toBe('n5');
  });
});
