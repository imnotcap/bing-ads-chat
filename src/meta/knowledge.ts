/**
 * What the app knows about running Meta Ads well – the assistant's and the Meta page's playbook.
 *
 * Built from three guides the team supplied (December 2026), plus Meta's own rules:
 * - MOJO: Mojo Dojo, "The Meta Ads Playbook" – 19 tactics (audiences, creative, fatigue, testing).
 * - QWESTYON: Qwestyon, "The Ultimate Guide to Meta Catalog Ads" (2026 edition) – research over
 *   115.7 billion impressions and a 15-point catalog checklist. Its brand results are before-and-
 *   after figures reported by the brands, not controlled experiments: a strong direction to test,
 *   never a promise.
 * - CLICKDREAM: Click Dream, "Meta Ads Made Affordable" workbook – the 70/20/10 budget, the
 *   targeting matrix, funnel arithmetic and the daily/weekly routine.
 * - META: Meta's documentation (learning phase, budget edits, attribution, rate limits).
 *
 * Kept free of app imports: the assistant's tools and the Meta page both read it.
 */

export type MetaTopic =
  | 'structure'
  | 'budget'
  | 'audiences'
  | 'creative'
  | 'catalog'
  | 'placements'
  | 'destination'
  | 'fatigue'
  | 'learning'
  | 'testing'
  | 'seasonal'
  | 'measurement'
  | 'scaling';

export type MetaSource = 'MOJO' | 'QWESTYON' | 'CLICKDREAM' | 'META' | 'PRAKSIS';

export const SOURCE_NAME: Record<MetaSource, string> = {
  MOJO: 'Mojo Dojo – The Meta Ads Playbook',
  QWESTYON: 'Qwestyon – Ultimate Guide to Meta Catalog Ads (2026)',
  CLICKDREAM: 'Click Dream – Meta Ads Made Affordable',
  META: 'Metas dokumentation',
  PRAKSIS: 'Branchepraksis (tommelfingerregel – ikke fra guiderne)',
};

export interface MetaRule {
  id: string;
  topic: MetaTopic;
  /** The rule, in Danish – what to do. */
  rule: string;
  /** Why, with the measured effect where the guide gives one. */
  why: string;
  source: MetaSource;
  /** The automatic check on the Meta page that looks for it (analysis.ts), if any. */
  check?: MetaCheckId;
}

export type MetaCheckId =
  | 'vertical_variant'
  | 'product_page'
  | 'retargeting_multi_image'
  | 'frequency'
  | 'ab_test_live'
  | 'funnel_creative'
  | 'lookalike_1pct'
  | 'site_visitors_audience'
  | 'budget_tiers'
  | 'learning_phase'
  | 'catalog_volume'
  | 'catalog_video'
  | 'feed_sale_price'
  | 'feed_brand'
  | 'feed_links'
  | 'relevance'
  | 'tracking'
  | 'cta_test'
  | 'learning_budget'
  | 'exclude_buyers';

export const META_RULES: MetaRule[] = [
  /* ---------------------------------- structure & funnel ---------------------------------- */
  {
    id: 'three_friends',
    topic: 'structure',
    rule: 'Del målgruppen i tre "venner" med hver sin annonce: fremmede (kender jer ikke – stærkt første indtryk, klart budskab), bekendte (har hørt om jer – fremhæv fordele og features) og bedste venner (kender og elsker jer – nyheder og eksklusive tilbud).',
    why: 'Samme annonce til alle tre giver "hvorfor ser jeg den her?". Skræddersyet budskab pr. gruppe bygger tillid og flytter fremmede mod kunder.',
    source: 'MOJO',
    check: 'funnel_creative',
  },
  {
    id: 'funnel_creative_style',
    topic: 'structure',
    rule: 'Prospektering: fed opsætning og stort logo. Retargeting: mindre logo og blødere, fokuserede budskaber. Samme brandfarver i begge.',
    why: '+30 % konverteringer fra funnel-specifikke creatives (Qwestyon).',
    source: 'QWESTYON',
    check: 'funnel_creative',
  },
  {
    id: 'segment_one_message',
    topic: 'structure',
    rule: 'Segmentér målgruppen, og giv hvert segment ét budskab. Segmenterne analyseres hver for sig.',
    why: 'Højere relevans og konvertering, mindre spild – og indsigt i hvilke segmenter der bærer.',
    source: 'MOJO',
  },
  {
    id: 'one_focused_campaign',
    topic: 'structure',
    rule: 'Med lille budget: start med én fokuseret kampagne og én veldefineret målgruppe – ikke mange annoncesæt på én gang.',
    why: 'Budgettet spredes ellers så tyndt, at intet annoncesæt får data nok til at lære.',
    source: 'CLICKDREAM',
    check: 'learning_budget',
  },

  /* --------------------------------------- budget --------------------------------------- */
  {
    id: 'tiers_70_20_10',
    topic: 'budget',
    rule: 'Fordel budgettet i tre lag: 70 % kerne (det der virker), 20 % test (nye målgrupper og creatives), 10 % eksperimenter. Hold en lille nødreserve.',
    why: 'Kernen bærer resultatet, mens test og eksperimenter finder den næste vinder uden at sætte det hele på spil.',
    source: 'CLICKDREAM',
    check: 'budget_tiers',
  },
  {
    id: 'learning_budget',
    topic: 'budget',
    rule: 'Et annoncesæt skal have budget til ca. 50 optimeringshændelser (fx køb) på 7 dage: dagligt budget ≥ 50 × CPA / 7. Har det ikke det, så saml annoncesættene, eller optimér efter en hændelse tidligere i tragten.',
    why: 'Meta forlader først læringsfasen efter omkring 50 hændelser på en uge – under det er resultaterne ustabile ("Begrænset læring").',
    source: 'META',
    check: 'learning_budget',
  },
  {
    id: 'budget_steps',
    topic: 'budget',
    rule: 'Skalér budgetter i trin på højst ca. 20 %, og vent 3–4 dage mellem trinene. Et annoncesæts budget må højst ændres 4 gange i timen.',
    why: 'Store spring er en "væsentlig ændring", der kan starte læringsfasen forfra. Meta blokerer en time efter 4 budgetændringer.',
    source: 'META',
  },
  {
    id: 'roas_metric',
    topic: 'budget',
    rule: 'Mål effektiviteten på ROAS (og CPA) – ikke visninger, rækkevidde eller CTR alene.',
    why: 'Med begrænset budget er det omsætningen pr. krone, der afgør, om kampagnen skal skaleres.',
    source: 'CLICKDREAM',
  },

  /* -------------------------------------- audiences -------------------------------------- */
  {
    id: 'layer_interests',
    topic: 'audiences',
    rule: 'Lag specifikke interesser oven på hinanden (personer skal matche mindst én interesse i hvert lag) frem for én bred interesse.',
    why: 'Brede interesser dræner budgettet. "Niche targeting" anbefales af Meta selv (Mojo).',
    source: 'MOJO',
  },
  {
    id: 'lookalike_1pct',
    topic: 'audiences',
    rule: 'Byg en 1 % lookalike fra de bedste kunder (købere, høj ordreværdi). Start lille, og udvid til 2–5 % / 10 % ud fra resultater. Test forskellige kilder.',
    why: '1 % ligner kilden mest; 10 % er bredere. Jo større og mere repræsentativ kilden er, jo bedre.',
    source: 'MOJO',
    check: 'lookalike_1pct',
  },
  {
    id: 'custom_audiences',
    topic: 'audiences',
    rule: 'Hav custom audiences for websitebesøgende (fx 90 dage), kurv-forladere og leads/købere – og retarget dem med et relevant tilbud.',
    why: 'Folk der kender jer, klikker og konverterer mere: højere ROI og konverteringsrate (Mojo). E-handel: kurv-forladere får et særtilbud.',
    source: 'MOJO',
    check: 'site_visitors_audience',
  },
  {
    id: 'targeting_matrix',
    topic: 'audiences',
    rule: 'Tænk i tre præcisionsniveauer – bred, forfinet og præcis – med forventet pris og resultat for hver, og brug demografi, psykografi og adfærd.',
    why: 'Bred = billig rækkevidde, præcis = dyrere men varmere trafik. Matricen gør valget bevidst.',
    source: 'CLICKDREAM',
  },
  {
    id: 'exclude_buyers',
    topic: 'audiences',
    rule: 'Udeluk nylige købere og nuværende kunder fra prospektering (og fra tilbud, de ikke skal se).',
    why: 'Ellers betaler I for at vise "kom og køb" til dem, der lige har købt.',
    source: 'PRAKSIS',
    check: 'exclude_buyers',
  },

  /* --------------------------------------- creative --------------------------------------- */
  {
    id: 'pain_point',
    topic: 'creative',
    rule: 'Instagram: led med smertepunktet og vis løsningen ("problem + løsning = forvandling"). Energiske videoer med genkendelige situationer.',
    why: 'Følelser driver handling – "Ja! Det er præcis, hvad jeg mangler."',
    source: 'MOJO',
  },
  {
    id: 'ugc',
    topic: 'creative',
    rule: 'Brug kundernes eget indhold (fotos, video, anmeldelser – med tilladelse) som creative, i rotation.',
    why: 'Ægte mennesker skaber tillid og forbindelse.',
    source: 'MOJO',
  },
  {
    id: 'editorial',
    topic: 'creative',
    rule: 'Hav én redaktionel annonce kørende: informativ, naturlig tone, historiefortælling, flotte billeder – ikke råbende reklame.',
    why: 'Den smelter ind i feedet og står derfor ud.',
    source: 'MOJO',
  },
  {
    id: 'local_details',
    topic: 'creative',
    rule: 'Brug lokale detaljer: lokalt telefonnummer (ikke gratisnummer) og lokale referencer i annonce og landingsside.',
    why: '+25 % konverteringsrate med lokale numre i Metas egen research (Mojo).',
    source: 'MOJO',
  },
  {
    id: 'trendjacking',
    topic: 'creative',
    rule: 'Test trending lyd eller format hver måned (trendjacking).',
    why: 'Mere relevans og opmærksomhed i et overfyldt feed.',
    source: 'MOJO',
  },
  {
    id: 'lead_magnet',
    topic: 'creative',
    rule: 'Hav én lead magnet kørende (guide, rabatkode, tjekliste, webinar) til dem, der ikke er klar til at købe.',
    why: 'Fanger potentielle kunder, der mangler et ekstra skub.',
    source: 'MOJO',
  },
  {
    id: 'info_beats_aesthetics',
    topic: 'creative',
    rule: 'Vis rigtig produktinformation i annoncen: én fordel pr. produkt, pris, brand, specs, rating og leveringsløfte (5+ feltinformationer).',
    why: '+47 % performance med en fordel, +47 % med 5+ produktfelter, +46 % konvertering med social proof, +51 % ROAS (Danish Endurance: Trustpilot, levering og pris på ét kort).',
    source: 'QWESTYON',
  },

  /* ---------------------------------------- catalog ---------------------------------------- */
  {
    id: 'catalog_vs_static',
    topic: 'catalog',
    rule: 'Katalogannoncer (dynamiske produktannoncer fra feedet) er det format med størst løftestang for webshops.',
    why: '+23 % ROAS og −37 % CPA mod statiske billedannoncer på tværs af tusindvis af konti (Qwestyon).',
    source: 'QWESTYON',
  },
  {
    id: 'show_saving',
    topic: 'catalog',
    rule: 'Vis den præcise besparelse med før- og efterpris – udfyld sale_price ved siden af price i feedet.',
    why: '+48 % ROAS (SONOS), +77 % (G-Star RAW med "-40 %" og før/efter-pris).',
    source: 'QWESTYON',
    check: 'feed_sale_price',
  },
  {
    id: 'price_when_compared',
    topic: 'catalog',
    rule: 'Vis prisen, når kunderne sammenligner på pris (møbler, elektronik, rejser). Forvent lavere CTR – bedøm på køb og ROAS, ellers slukker I den version, der virker.',
    why: 'icelolly.com: −34 % CTR, men +42 % konvertering, −28 % pris pr. køb og +39 % ROAS. Nyheder kan testes uden pris (+39 %).',
    source: 'QWESTYON',
  },
  {
    id: 'product_names',
    topic: 'catalog',
    rule: 'Vis produktnavne/modelnavne, som kunderne søger på – og test gamle antagelser igen efter Metas algoritmeskift.',
    why: '+22 % ROAS efter Advantage+ – i 2022 var det modsat. Algoritmen har ændret sig.',
    source: 'QWESTYON',
  },
  {
    id: 'brand_field',
    topic: 'catalog',
    rule: 'Udfyld brand for alle produkter, I forhandler – mærkets logo på kortet låner den tillid, kunderne allerede har.',
    why: '+82 % ROAS (Deichmann: FILA og adidas-logo fra feedet).',
    source: 'QWESTYON',
    check: 'feed_brand',
  },
  {
    id: 'template_per_type',
    topic: 'catalog',
    rule: 'Giv hver produkttype sin egen skabelon, valgt automatisk fra feedet (fx packshot til sko, on-model til tøj, besparelse når sale_price er sat, brand-kort ved fuld pris).',
    why: '+85 % konverteringsrate (Hummel), +43 % ROAS med packshot + on-model.',
    source: 'QWESTYON',
  },
  {
    id: 'gutenberg',
    topic: 'catalog',
    rule: 'Design til øjets scan: produktnavn øverst til venstre, produktet i midten, logo nederst til højre – samme layout på alle kort.',
    why: 'Øjet læser top-venstre → midte → bund-højre. Logo +7 % ROAS, split-layout +45 %.',
    source: 'QWESTYON',
  },
  {
    id: 'product_colours',
    topic: 'catalog',
    rule: 'Lad produktets egen farve styre baggrund, banner og ramme.',
    why: '+79 % ROAS (Sherpa), op til +216 % (outlier).',
    source: 'QWESTYON',
  },
  {
    id: 'age_split',
    topic: 'catalog',
    rule: 'Del creatives efter aldersgruppe eller segment (age_group, custom_label_0–4 i feedet).',
    why: '+52 % ROAS (adidas: børn/voksne). Algoritmen lærer, hvem der skal se hvilken version.',
    source: 'QWESTYON',
  },
  {
    id: 'retargeting_2_3_images',
    topic: 'catalog',
    rule: 'Brug 2–3 billeder (karrusel / flere vinkler) i retargeting.',
    why: '+33 % ROAS: beslutningstagere har brug for en ekstra vinkel, der svarer på indvendingen.',
    source: 'QWESTYON',
    check: 'retargeting_multi_image',
  },
  {
    id: 'more_live_catalog_ads',
    topic: 'catalog',
    rule: 'Hav mange levende katalogannoncer – et dybt, velholdt feed giver flere "creatives" uden produktion.',
    why: 'Topannoncører har i snit 67 levende katalogannoncer, bundannoncører 39.',
    source: 'QWESTYON',
    check: 'catalog_volume',
  },
  {
    id: 'catalog_video',
    topic: 'catalog',
    rule: 'Tilføj et skabelonbaseret videosæt (produktbillede, pris, én fordel, logo) ved siden af de statiske – ikke i stedet for.',
    why: '−50 % pris pr. køb og −60 % pris pr. linkklik mod statiske annoncer.',
    source: 'QWESTYON',
    check: 'catalog_video',
  },
  {
    id: 'new_arrivals',
    topic: 'catalog',
    rule: 'Kør et nyhedsdesign, der kun vises de første ~30 dage efter produktet kom i kataloget, og slår sig selv fra.',
    why: '+39 % til +44 % ROAS. Kampagnen er den samme, så læringen fortsætter.',
    source: 'QWESTYON',
  },

  /* --------------------------------------- placements --------------------------------------- */
  {
    id: 'vertical_9_16',
    topic: 'placements',
    rule: 'Lav en ægte 9:16-version af hver annonce, der kører i Stories og Reels – byg layoutet om (navn og pris øverst, produktet i fuld størrelse), skalér ikke bare firkanten op. Kør 1:1 (eller 4:5) i feed ved siden af.',
    why: '90 % af brands gør det ikke, og firkanten får sorte bjælker. +34 % til +82 % ROAS (Mizuno, Leo Lin). Den højeste ROI-ændring i guiden.',
    source: 'QWESTYON',
    check: 'vertical_variant',
  },
  {
    id: 'safe_zone',
    topic: 'placements',
    rule: 'Hold pris, tilbud og logo ude af de nederste ca. 250 px af en 1080×1920-ramme (og den øverste profilbjælke).',
    why: 'Der ligger Instagrams knapper og tekst – detaljerne forsvinder bag dem.',
    source: 'QWESTYON',
  },

  /* --------------------------------------- destination --------------------------------------- */
  {
    id: 'product_page',
    topic: 'destination',
    rule: 'Send hver annonce til en produktside – aldrig en kategoriside. Tjek link-feltet i feedet, annoncernes URL og hold UTM-parametrene ens, når destinationen ændres.',
    why: '−24 % ROAS for trafik til kategorisider under Metas 2025-algoritme – det største fald i datasættet. Én annonce, ét produkt, én side, én beslutning.',
    source: 'QWESTYON',
    check: 'product_page',
  },

  /* ----------------------------------------- fatigue ----------------------------------------- */
  {
    id: 'ad_fatigue',
    topic: 'fatigue',
    rule: 'Hold øje med frekvensen, og skift creative ved træthed. Tegn: faldende visninger og rækkevidde, faldende CTR, stigende CPC og negativ feedback.',
    why: 'Faldende relevans, mætning, bannerblindhed og slidte creatives giver dårligere resultater, selv om intet er ændret.',
    source: 'MOJO',
    check: 'frequency',
  },
  {
    id: 'frequency_levels',
    topic: 'fatigue',
    rule: 'Tommelfingerregel for frekvens over 7 dage: prospektering over ca. 3 = hold øje, over ca. 4,5 = udskift. Retargeting tåler mere: over ca. 6 = hold øje, over ca. 10 = udskift.',
    why: 'Små, varme målgrupper ser annoncen oftere – men stiger frekvensen samtidig med faldende CTR, er den slidt.',
    source: 'PRAKSIS',
    check: 'frequency',
  },
  {
    id: 'audience_decay',
    topic: 'fatigue',
    rule: 'Følg sidens rækkevidde månedligt for "audience decay" – faldende rækkevidde, stigende CPC og lavere konvertering trods jævne opslag.',
    why: 'Algoritmeskift, købte likes, målgruppeskift og uinteressant indhold får publikum til at skrumpe.',
    source: 'MOJO',
  },

  /* ----------------------------------------- learning ----------------------------------------- */
  {
    id: 'learning_phase',
    topic: 'learning',
    rule: 'Lad annoncesæt i læringsfasen være (ingen væsentlige ændringer i målretning, creative, optimering eller store budgetspring), indtil de har ca. 50 hændelser på 7 dage. "Begrænset læring" = saml annoncesæt eller hæv budgettet.',
    why: 'Hver væsentlig ændring starter læringen forfra (Meta).',
    source: 'META',
    check: 'learning_phase',
  },
  {
    id: 'background_swaps',
    topic: 'learning',
    rule: 'Test via baggrunds- og designskift på eksisterende annoncer – ikke via nye kampagner – så læringsfasen aldrig nulstilles.',
    why: '+41 % ROAS (Rezet: kun baggrunden ændret, målretning og kampagnedata urørt).',
    source: 'QWESTYON',
  },

  /* ----------------------------------------- testing ----------------------------------------- */
  {
    id: 'ab_always_on',
    topic: 'testing',
    rule: 'Hav altid en A/B-test kørende – test én ting ad gangen og lad den køre ca. to uger, før I dømmer.',
    why: 'Det der virker i dag, virker måske ikke i morgen. Test erstatter gætteri med data.',
    source: 'MOJO',
    check: 'ab_test_live',
  },
  {
    id: 'ab_themes',
    topic: 'testing',
    rule: 'Fire testtemaer: visuelt (billede vs. video, farver, modeller vs. rigtige mennesker), budskab (problem/løsning vs. fordel, følelse vs. fornuft, formel vs. uformel), målretning (bred vs. smal, lookalike vs. interesse, custom vs. gemt) og CTA (stærk vs. blød, én vs. flere, hast vs. fordel).',
    why: 'Strukturerede tests giver indsigt, der kan bruges på tværs af kampagner.',
    source: 'MOJO',
    check: 'cta_test',
  },
  {
    id: 'weakest_number',
    topic: 'testing',
    rule: 'Vælg de tre tiltag, der rammer jeres svageste tal (rækkevidde, klikrate eller konvertering), kør dem en måned, og kom tilbage til listen.',
    why: '19 taktikker er et års arbejde, ikke en uges.',
    source: 'MOJO',
  },

  /* ----------------------------------------- seasonal ----------------------------------------- */
  {
    id: 'seasonal_variants',
    topic: 'seasonal',
    rule: 'Til højsæson: lav sæsonvarianter af designs, der allerede kører, i de altid-aktive kampagner – byt budskabet ind og ud efter plan. Vis tilbuddet tydeligt uden at overtage produktbilledet.',
    why: '+79 % for sæsonannoncer med synligt tilbud (Tretorn). Læringsfasen fortsætter, fordi kampagnen er den samme.',
    source: 'QWESTYON',
  },
  {
    id: 'black_friday',
    topic: 'seasonal',
    rule: 'Black Friday/Black Week: tre ting på kortet – prisen stort, den præcise besparelse (badge + overstreget førpris) og produktets eget brand fra feedet. Udfyld sale_price og brand før, og planlæg skiftet ind og ud.',
    why: '+62 % (boohooMAN, pris på kortet), +77 % (G-Star), +82 % ROAS (Deichmann, brand-logo).',
    source: 'QWESTYON',
  },
  {
    id: 'urgency_swap',
    topic: 'seasonal',
    rule: 'Hastebudskaber ("Bestil nu – leveret før d. 23.", "tilbage på lager", delbetaling) byttes ind i et eksisterende design – ikke en ny kampagne.',
    why: '"Back in stock" i designet: +34 % ROAS (Blundstone). Segmentpris side om side: +42 % konvertering.',
    source: 'QWESTYON',
  },

  /* --------------------------------------- measurement --------------------------------------- */
  {
    id: 'pixel_capi',
    topic: 'measurement',
    rule: 'Pixel og Conversions API skal sende køb med værdi. Tjek konverteringssporingen dagligt, og forbruget (pacing) dagligt.',
    why: 'Uden køb og værdi kan Meta ikke optimere efter ROAS – og I kan ikke bedømme noget.',
    source: 'CLICKDREAM',
    check: 'tracking',
  },
  {
    id: 'attribution',
    topic: 'measurement',
    rule: 'Metas køb er Metas egen attribuering (typisk 7 dages klik + 1 dags visning). Siden januar 2026 findes 7- og 28-dages visning ikke længere i API\'et. Sammenlign aldrig 1:1 med webshoppens ordrer eller Microsofts konverteringer.',
    why: 'Forskellige vinduer og modeller tæller forskelligt – samme kunde kan tælles af flere kanaler.',
    source: 'META',
  },
  {
    id: 'relevance_diagnostics',
    topic: 'measurement',
    rule: 'Brug Metas relevansdiagnoser (kvalitet, engagement, konvertering – over/under gennemsnittet) på annoncer med over 500 visninger til at finde svage creatives.',
    why: 'Under gennemsnittet på kvalitet = creative; på konvertering = tilbud/landingsside.',
    source: 'META',
    check: 'relevance',
  },
  {
    id: 'routine',
    topic: 'measurement',
    rule: 'Dagligt: forbrugstempo og konverteringssporing. Ugentligt: creative-performance, annoncetekster, målgrupper og ROAS pr. kampagne. Månedligt: strategigennemgang.',
    why: 'Fast rytme fanger fejl tidligt uden at ændre så tit, at læringen nulstilles.',
    source: 'CLICKDREAM',
  },

  /* ----------------------------------------- scaling ----------------------------------------- */
  {
    id: 'scaling_triggers',
    topic: 'scaling',
    rule: 'Skalér, når et annoncesæt er ude af læringsfasen og har stabil ROAS over målet i mindst 7 dage – i trin på ca. 20 %. Skær ned eller pause, når ROAS ligger under break-even (1 / bruttomargin) efter læringsfasen.',
    why: 'Break-even-ROAS er grænsen for, om annoncerne tjener penge. ROAS = gennemsnitlig ordreværdi / CPA.',
    source: 'CLICKDREAM',
  },
  {
    id: 'automated_rules',
    topic: 'scaling',
    rule: 'Automatiske regler beskrives med formål, udløser, handling og frekvens – fx "pause annonce når CPA > 2× mål efter 1.000 kr. forbrug, tjek dagligt".',
    why: 'Faste regler beskytter budgettet, også når ingen kigger.',
    source: 'CLICKDREAM',
  },
];

export const TOPIC_LABEL: Record<MetaTopic, string> = {
  structure: 'Struktur og tragt',
  budget: 'Budget',
  audiences: 'Målgrupper',
  creative: 'Creatives',
  catalog: 'Katalogannoncer',
  placements: 'Placeringer og formater',
  destination: 'Landingsside',
  fatigue: 'Annoncetræthed',
  learning: 'Læringsfase',
  testing: 'Test',
  seasonal: 'Sæson og Black Friday',
  measurement: 'Måling',
  scaling: 'Skalering',
};

export const rulesFor = (topic: MetaTopic) => META_RULES.filter((r) => r.topic === topic);
export const ruleById = (id: string) => META_RULES.find((r) => r.id === id);

/** Funnel arithmetic (Click Dream): what a budget buys at a CPC, CTR and conversion rate. */
export function funnelMath(input: { dailyBudget: number; cpc: number; conversionRate: number; aov?: number; margin?: number }) {
  const clicks = input.cpc > 0 ? input.dailyBudget / input.cpc : 0;
  const conversions = clicks * input.conversionRate;
  const cpa = conversions > 0 ? input.dailyBudget / conversions : null;
  const roas = input.aov && cpa ? input.aov / cpa : null;
  const breakEvenRoas = input.margin && input.margin > 0 ? 1 / input.margin : null;
  return { clicks, conversions, cpa, roas, breakEvenRoas };
}

/** The daily budget an ad set needs to get ~50 optimisation events in 7 days (Meta's learning phase). */
export const learningBudget = (cpa: number) => (cpa > 0 ? (50 * cpa) / 7 : null);

/** 70/20/10 (Click Dream). */
export const TIER_SPLIT = { core: 0.7, test: 0.2, experiment: 0.1 } as const;
