/** Small pieces the Meta page's tabs share: number formats, badges and the "ask the assistant" button. */
import { MessageSquare } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { CheckStatus, FatigueLevel, FunnelStage } from '@/meta/analysis';
import { metaStatus } from '@/meta/api';
import { cn } from '@/lib/utils';
import { useUi } from '@/stores/ui';
import { startChat } from '../chat/startChat';

export const roasText = (v: number | null) => (v === null ? '–' : `${v.toFixed(2).replace('.', ',')}x`);
export const pctText = (v: number | null, d = 2) => (v === null ? '–' : `${(v * 100).toFixed(d).replace('.', ',')} %`);
export const deltaText = (v: number | null) => (v === null || !Number.isFinite(v) ? null : `${v > 0 ? '+' : ''}${Math.round(v * 100)} %`);
export const change = (now: number | null, before: number | null) => (now === null || before === null || before === 0 ? null : now / before - 1);

export function StatusDot({ status }: { status: string }) {
  const active = status === 'ACTIVE';
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[12px]', active ? 'text-positive' : 'text-muted')}>
      <span className={cn('size-1.5 rounded-full', active ? 'bg-positive' : 'bg-subtle')} />
      {metaStatus(status)}
    </span>
  );
}

const STAGE_STYLE: Record<FunnelStage, string> = {
  cold: 'bg-[#e8f0fe] text-[#1a56db]',
  lookalike: 'bg-[#e8f0fe] text-[#1a56db]',
  advantage: 'bg-[#efe9ff] text-[#6d28d9]',
  warm: 'bg-[#fff4e5] text-[#b45309]',
  customers: 'bg-[#e7f8ef] text-[#047857]',
};
const STAGE_SHORT: Record<FunnelStage, string> = { cold: 'Fremmede', lookalike: 'Lookalike', advantage: 'Advantage+', warm: 'Retargeting', customers: 'Kunder' };

export function StageBadge({ stage }: { stage: FunnelStage }) {
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium', STAGE_STYLE[stage])}>{STAGE_SHORT[stage]}</span>;
}

export function FatigueBadge({ level, reasons }: { level: FatigueLevel; reasons: string[] }) {
  if (level === 'ok') return null;
  return (
    <span title={reasons.join(' · ')} className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium', level === 'fatigued' ? 'bg-negative-bg text-negative' : 'bg-warning-bg text-warning')}>
      {level === 'fatigued' ? 'Træt' : 'Hold øje'}
    </span>
  );
}

export const STATUS_STYLE: Record<CheckStatus, { label: string; dot: string; text: string; bg: string }> = {
  pass: { label: 'OK', dot: 'bg-positive', text: 'text-positive', bg: 'bg-positive-bg' },
  warn: { label: 'Kan forbedres', dot: 'bg-warning', text: 'text-warning', bg: 'bg-warning-bg' },
  fail: { label: 'Skal rettes', dot: 'bg-negative', text: 'text-negative', bg: 'bg-negative-bg' },
  unknown: { label: 'Ukendt', dot: 'bg-subtle', text: 'text-muted', bg: 'bg-line-2' },
};

/** Opens a new chat with the question. */
export function AskButton({ prompt, label = 'Spørg assistenten', size = 'sm', variant = 'secondary' }: { prompt: string; label?: string; size?: 'sm' | 'md'; variant?: 'secondary' | 'default' | 'ghost' }) {
  const go = useUi((s) => s.go);
  return (
    <Button
      variant={variant}
      size={size}
      onClick={(e) => {
        e.stopPropagation();
        go('chat');
        void startChat(prompt, [], { fresh: true });
      }}
    >
      <MessageSquare /> {label}
    </Button>
  );
}

/** A score from 0 to 100 as a ring. */
export function ScoreRing({ score, size = 84 }: { score: number; size?: number }) {
  const r = size / 2 - 7;
  const c = 2 * Math.PI * r;
  const color = score >= 75 ? '#16a34a' : score >= 50 ? '#d97706' : '#dc2626';
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${score} af 100`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef0f4" strokeWidth={7} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={7} strokeLinecap="round" strokeDasharray={`${(score / 100) * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" className="fill-ink" style={{ fontSize: size * 0.3, fontWeight: 600 }}>
        {score}
      </text>
    </svg>
  );
}
