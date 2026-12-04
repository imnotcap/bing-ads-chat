/**
 * An ad as people see it: in the feed (1:1, 4:5 or 1.91:1) and in Stories/Reels (9:16) – drawn
 * here from the creative, with Instagram's interface zones hatched (Qwestyon: keep price, offer
 * and logo out of the bottom ~250 px of a 1080×1920 frame) and the black bars a square ad gets in
 * a vertical placement. Next to it, Meta's own preview (an iframe on facebook.com) per placement.
 */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { AlertTriangle, ImageIcon, Loader2 } from '@/components/icons';
import { Segmented } from '@/components/ui/controls';
import { metaPreview, type MetaPreviewFormat } from '@/meta/api';
import type { SnapAd } from '@/meta/types';
import { cn, errorMessage } from '@/lib/utils';

const CTA_DA: Record<string, string> = {
  SHOP_NOW: 'Køb nu',
  LEARN_MORE: 'Læs mere',
  SIGN_UP: 'Tilmeld',
  ORDER_NOW: 'Bestil nu',
  BUY_NOW: 'Køb nu',
  GET_OFFER: 'Få tilbud',
  CONTACT_US: 'Kontakt os',
  SUBSCRIBE: 'Abonnér',
  SEE_MORE: 'Se mere',
  BOOK_TRAVEL: 'Book nu',
  DOWNLOAD: 'Download',
  GET_QUOTE: 'Få et tilbud',
  APPLY_NOW: 'Ansøg nu',
  WATCH_MORE: 'Se mere',
  NO_BUTTON: '',
};
export const ctaLabel = (c?: string) => (c ? (CTA_DA[c] ?? c.replace(/_/g, ' ').toLowerCase()) : 'Læs mere');
const domain = (url?: string) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '').toUpperCase() : '';
  } catch {
    return '';
  }
};

function Media({ src, aspect, className, contain }: { src?: string; aspect: number; className?: string; contain?: boolean }) {
  return (
    <div className={cn('relative w-full overflow-hidden bg-[#f0f1f4]', className)} style={{ aspectRatio: String(aspect) }}>
      {src ? (
        <img src={src} alt="" className={cn('absolute inset-0 size-full', contain ? 'object-contain' : 'object-cover')} referrerPolicy="no-referrer" loading="lazy" />
      ) : (
        <div className="absolute inset-0 grid place-items-center text-subtle">
          <ImageIcon className="size-8" />
        </div>
      )}
    </div>
  );
}

function FeedMock({ ad, page }: { ad: SnapAd; page: string }) {
  const c = ad.creative;
  const img = c?.imageUrl || c?.thumbnailUrl || c?.cards[0]?.imageUrl;
  const aspect = c?.aspect && c.aspect > 0.7 && c.aspect < 2 ? c.aspect : 1;
  const [more, setMore] = useState(false);
  const text = c?.body ?? '';
  return (
    <div className="w-[320px] overflow-hidden rounded-[22px] border border-line bg-white shadow-[0_8px_30px_-12px_rgb(18_18_22/0.25)]">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <span className="grid size-8 place-items-center rounded-full bg-ink text-[12px] font-semibold text-white">{page.slice(0, 1)}</span>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[13px] font-semibold text-ink">{page}</div>
          <div className="text-[11px] text-muted">Sponsoreret</div>
        </div>
      </div>
      {text && (
        <p className="whitespace-pre-line px-3 pb-2 text-[12.5px] leading-snug text-ink">
          {more || text.length <= 125 ? text : `${text.slice(0, 125).trimEnd()}… `}
          {!more && text.length > 125 && (
            <button type="button" className="text-muted" onClick={() => setMore(true)}>
              mere
            </button>
          )}
        </p>
      )}
      {c?.format === 'carousel' && c.cards.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto px-3 pb-1">
          {c.cards.map((card, i) => (
            <div key={i} className="w-[220px] shrink-0 overflow-hidden rounded-lg border border-line">
              <Media src={card.imageUrl} aspect={1} />
              <div className="truncate px-2 py-1.5 text-[12px] font-medium text-ink">{card.title ?? ' '}</div>
            </div>
          ))}
        </div>
      ) : c?.format === 'catalog' ? (
        <div className="relative">
          <Media src={img} aspect={1} />
          <span className="absolute left-2 top-2 rounded-md bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white">Katalog – produkterne skifter pr. person</span>
        </div>
      ) : (
        <Media src={img} aspect={aspect} />
      )}
      <div className="flex items-center gap-3 border-t border-line bg-[#f7f8fa] px-3 py-2.5">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-[10.5px] text-muted">{domain(c?.link)}</div>
          <div className="truncate text-[13px] font-semibold text-ink">{c?.title ?? ad.name}</div>
          {c?.description && <div className="truncate text-[11.5px] text-muted">{c.description}</div>}
        </div>
        {ctaLabel(c?.cta) && <span className="shrink-0 rounded-md bg-[#e4e6eb] px-3 py-1.5 text-[12px] font-semibold text-ink">{ctaLabel(c?.cta)}</span>}
      </div>
    </div>
  );
}

/** Whether the creative has a vertical asset (9:16) – else a square sits letterboxed in Stories/Reels. */
export const hasVertical = (ad: SnapAd) => !!ad.creative && (ad.creative.placementRules > 0 || ad.creative.aspects.some((a) => a <= 0.65));

function StoryMock({ ad, page, zones }: { ad: SnapAd; page: string; zones: boolean }) {
  const c = ad.creative;
  const vertical = hasVertical(ad);
  const img = c?.imageUrl || c?.thumbnailUrl || c?.cards[0]?.imageUrl;
  return (
    <div className="relative w-[270px] overflow-hidden rounded-[26px] bg-black shadow-[0_8px_30px_-12px_rgb(18_18_22/0.4)]" style={{ aspectRatio: '9 / 16' }}>
      {/* A square/landscape asset is centred with bars – what Qwestyon calls "a square dropped into a 9:16 slot". */}
      <div className={cn('absolute inset-0', !vertical && 'flex items-center')}>
        {vertical ? (
          img ? (
            <img src={img} alt="" className="size-full object-cover" referrerPolicy="no-referrer" />
          ) : null
        ) : (
          <Media src={img} aspect={c?.aspect && c.aspect > 0.7 ? c.aspect : 1} contain />
        )}
      </div>
      <div className="absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/50 to-transparent px-3 pb-6 pt-3">
        <div className="absolute inset-x-3 top-1.5 h-0.5 rounded bg-white/50" />
        <span className="grid size-7 place-items-center rounded-full bg-white text-[11px] font-semibold text-ink">{page.slice(0, 1)}</span>
        <span className="text-[12px] font-semibold text-white">{page}</span>
        <span className="text-[11px] text-white/70">Sponsoreret</span>
      </div>
      {zones && (
        <>
          <div className="absolute inset-x-0 top-0 h-[14%] border-b border-dashed border-white/60 bg-[repeating-linear-gradient(135deg,rgba(255,80,80,0.28)_0_6px,transparent_6px_12px)]" />
          {/* Bottom 250 of 1920 px ≈ 13 %. */}
          <div className="absolute inset-x-0 bottom-0 flex h-[13%] items-start justify-center border-t border-dashed border-white/70 bg-[repeating-linear-gradient(135deg,rgba(255,80,80,0.32)_0_6px,transparent_6px_12px)] pt-1">
            <span className="rounded bg-black/60 px-1.5 py-0.5 text-[9.5px] font-medium text-white">Instagrams knapper – ingen pris, tilbud eller logo her</span>
          </div>
        </>
      )}
      <div className="absolute inset-x-0 bottom-[15%] flex justify-center">
        <span className="rounded-full bg-white px-4 py-1.5 text-[12px] font-semibold text-ink shadow">{ctaLabel(c?.cta) || 'Læs mere'}</span>
      </div>
      {!vertical && (
        <div className="absolute inset-x-2 top-12 flex items-start gap-1.5 rounded-lg bg-warning px-2 py-1.5 text-[11px] font-medium leading-snug text-white">
          <AlertTriangle className="mt-px size-3.5 shrink-0" /> Ingen 9:16-version – firkanten vises med sorte bjælker
        </div>
      )}
    </div>
  );
}

const META_FORMATS: { value: MetaPreviewFormat; label: string }[] = [
  { value: 'MOBILE_FEED_STANDARD', label: 'Facebook-feed' },
  { value: 'INSTAGRAM_STANDARD', label: 'Instagram-feed' },
  { value: 'INSTAGRAM_STORY', label: 'Instagram Stories' },
  { value: 'INSTAGRAM_REELS', label: 'Reels' },
];

function MetaOwn({ ad }: { ad: SnapAd }) {
  const [format, setFormat] = useState<MetaPreviewFormat>('MOBILE_FEED_STANDARD');
  const q = useQuery({ queryKey: ['meta', 'preview', ad.id, format], queryFn: () => metaPreview(ad.id, format), staleTime: 10 * 60_000, retry: false });
  return (
    <div className="flex flex-col items-center gap-3">
      <Segmented size="sm" layoutId={`meta-own-${ad.id}`} value={format} onChange={setFormat} options={META_FORMATS} />
      <div className="grid min-h-[560px] w-[360px] place-items-center overflow-hidden rounded-2xl border border-line bg-white">
        {q.isLoading ? (
          <span className="text-[13px] text-muted">
            <Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter Metas forhåndsvisning …
          </span>
        ) : q.error ? (
          <p className="px-6 text-center text-[13px] text-negative">{errorMessage(q.error)}</p>
        ) : q.data?.src ? (
          <iframe title="Metas forhåndsvisning" src={q.data.src} className="h-[600px] w-full border-0" sandbox="allow-scripts allow-same-origin allow-popups" referrerPolicy="no-referrer" />
        ) : (
          <p className="px-6 text-center text-[13px] text-muted">Meta har ingen forhåndsvisning af annoncen i denne placering.</p>
        )}
      </div>
    </div>
  );
}

export function AdPreview({ ad, page }: { ad: SnapAd; page: string }) {
  const [mode, setMode] = useState<'feed' | 'story' | 'meta'>('feed');
  const [zones, setZones] = useState(true);
  return (
    <div className="flex flex-col items-center gap-3">
      <Segmented
        size="sm"
        layoutId={`meta-preview-${ad.id}`}
        value={mode}
        onChange={setMode}
        options={[
          { value: 'feed', label: 'Feed' },
          { value: 'story', label: 'Stories / Reels' },
          { value: 'meta', label: 'Metas egen' },
        ]}
      />
      {mode === 'feed' && <FeedMock ad={ad} page={page} />}
      {mode === 'story' && (
        <>
          <StoryMock ad={ad} page={page} zones={zones} />
          <label className="flex items-center gap-2 text-[12px] text-muted">
            <input type="checkbox" checked={zones} onChange={(e) => setZones(e.target.checked)} /> Vis Instagrams knapzoner
          </label>
        </>
      )}
      {mode === 'meta' && <MetaOwn ad={ad} />}
    </div>
  );
}

/** A small thumbnail for lists and the gallery. */
export function AdThumb({ ad, className }: { ad: SnapAd; className?: string }) {
  const c = ad.creative;
  const src = c?.thumbnailUrl || c?.imageUrl || c?.cards[0]?.imageUrl;
  return (
    <div className={cn('relative overflow-hidden rounded-lg bg-[#f0f1f4]', className)}>
      {src ? <img src={src} alt="" className="absolute inset-0 size-full object-cover" referrerPolicy="no-referrer" loading="lazy" /> : <ImageIcon className="absolute inset-0 m-auto size-5 text-subtle" />}
    </div>
  );
}
