/**
 * Dashboard → Meta Ads: one view per submenu, all on the same snapshot of the account
 * (MetaShell → src/meta/api.ts → the Worker) and its analysis (src/meta/analysis.ts, insights.ts)
 * – the same the assistant's Meta tools use. Changes go through the assistant (approval card).
 */
import type { View } from '@/stores/ui';
import { MetaAds } from './MetaAds';
import { MetaAudiences } from './MetaAudiences';
import { MetaCampaigns } from './MetaCampaigns';
import { MetaCatalog } from './MetaCatalog';
import { MetaCompetitors } from './MetaCompetitors';
import { MetaDaily } from './MetaDaily';
import { MetaHealth } from './MetaHealth';
import { MetaOverview } from './MetaOverview';
import { MetaPlacements } from './MetaPlacements';
import { MetaSeason } from './MetaSeason';
import { MetaShell } from './MetaShell';
import { MetaTests } from './MetaTests';

export type MetaView = Extract<View, `meta${string}`>;

export const META_VIEWS: { view: MetaView; label: string; title: string; description: string }[] = [
  { view: 'meta', label: 'Overblik', title: 'Meta Ads', description: 'Facebook og Instagram: resultater mod perioden før, sundhedsscore og de tre ting at gøre først, tragten og budgettet mod 70/20/10.' },
  { view: 'meta-daily', label: 'Dagligt overblik', title: 'Dagligt overblik', description: 'Dag for dag – med eller uden retargeting. Klik på en dag for annoncerne og produkterne, der solgte. Og Meta mod Microsoft og webshoppens egne ordrer.' },
  { view: 'meta-campaigns', label: 'Kampagner', title: 'Kampagner', description: 'Kampagner → annoncesæt (tragt-trin, læringsfase og budgettet den kræver) → annoncer – og budgetflyt fra svage til stærke annoncesæt.' },
  { view: 'meta-ads', label: 'Annoncer', title: 'Annoncer', description: 'Hver annonce med billede, træthed og tal – forhåndsvisning i feed og Stories/Reels med Instagrams knapzoner, Metas egen forhåndsvisning og tekst-tjek mod playbooken.' },
  { view: 'meta-audiences', label: 'Målgrupper', title: 'Målgrupper', description: 'Tragten fra fremmede til bedste venner, alle målgrupper og lookalikes – hvor de bruges, og hvad de giver – og hvad der mangler.' },
  { view: 'meta-placements', label: 'Placeringer og demografi', title: 'Placeringer og demografi', description: 'Hvor pengene går hen: alder og køn, placering, enhed, time og region – og hvilke segmenter der spilder penge, og hvilke der bærer.' },
  { view: 'meta-catalog', label: 'Katalog', title: 'Katalog', description: 'Produktfeedet bag katalogannoncerne (tilbudspris, brand, produktsidelinks) og hvad hvert produkt tjener.' },
  { view: 'meta-tests', label: 'Test', title: 'Test', description: 'A/B-testen i hvert annoncesæt med signifikans og to-ugers-reglen – og de fire testtemaer, kontoen ikke tester endnu.' },
  { view: 'meta-season', label: 'Sæsonplan', title: 'Sæsonplan', description: 'Black Week, jul og udsalg efter katalogguiden: feed, sæsonvariant i de altid-aktive kampagner, planlagt skift og budget i trin.' },
  { view: 'meta-competitors', label: 'Konkurrenter', title: 'Konkurrenter', description: 'Konkurrenternes aktive annoncer i Metas annoncebibliotek – og hvor længe de har kørt.' },
  { view: 'meta-health', label: 'Sundhedstjek', title: 'Sundhedstjek', description: 'Alle tjek mod teamets playbook (Mojo Dojo, Qwestyon, Click Dream og Metas egne regler) med beviser – og hele playbooken.' },
];

export function MetaPage({ view }: { view: MetaView }) {
  const meta = META_VIEWS.find((v) => v.view === view) ?? META_VIEWS[0]!;
  return (
    <MetaShell key={view} title={meta.title} description={meta.description} showPeriod={view !== 'meta-competitors' && view !== 'meta-season'}>
      {(d) => {
        switch (view) {
          case 'meta-daily':
            return <MetaDaily d={d} />;
          case 'meta-campaigns':
            return <MetaCampaigns s={d.s} views={d.views} />;
          case 'meta-ads':
            return <MetaAds views={d.views} page={d.s.account.name} currency={d.s.account.currency} />;
          case 'meta-audiences':
            return <MetaAudiences d={d} />;
          case 'meta-placements':
            return <MetaPlacements d={d} />;
          case 'meta-catalog':
            return <MetaCatalog d={d} />;
          case 'meta-tests':
            return <MetaTests d={d} />;
          case 'meta-season':
            return <MetaSeason d={d} />;
          case 'meta-competitors':
            return <MetaCompetitors />;
          case 'meta-health':
            return <MetaHealth a={d.a} />;
          default:
            return <MetaOverview s={d.s} a={d.a} />;
        }
      }}
    </MetaShell>
  );
}
