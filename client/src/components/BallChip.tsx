import type { BallDto } from '@krikbuzz/shared';

/** Coloured chip for one delivery: W red, 4 blue, 6 purple, extras amber, dot grey. */
export function ballTone(b: Pick<BallDto, 'isWicket' | 'runsBat' | 'extraType'>): string {
  if (b.isWicket) return 'bg-wicket text-white';
  if (b.runsBat === 6) return 'bg-six text-navy-950';
  if (b.runsBat === 4) return 'bg-four text-navy-950';
  if (b.extraType) return 'bg-extra/90 text-navy-950';
  if (b.runsBat === 0) return 'bg-navy-700 text-slate-300';
  return 'bg-slate-200 text-navy-950';
}

export function describeBall(b: BallDto): string {
  if (b.isWicket) return `Wicket: ${b.dismissedBatter} ${b.wicketKind}`;
  switch (b.extraType) {
    case 'wide':
      return `Wide, ${b.extraRuns} run${b.extraRuns > 1 ? 's' : ''}`;
    case 'no_ball':
      return b.runsBat ? `No-ball plus ${b.runsBat}` : 'No-ball';
    case 'bye':
      return `${b.extraRuns} bye${b.extraRuns > 1 ? 's' : ''}`;
    case 'leg_bye':
      return `${b.extraRuns} leg bye${b.extraRuns > 1 ? 's' : ''}`;
  }
  if (b.runsBat === 0) return 'Dot ball';
  if (b.runsBat === 4) return 'Four';
  if (b.runsBat === 6) return 'Six';
  return `${b.runsBat} run${b.runsBat > 1 ? 's' : ''}`;
}

export function BallChip({ ball, size = 'md' }: { ball: BallDto; size?: 'sm' | 'md' }) {
  const dims = size === 'sm' ? 'h-7 min-w-7 text-[11px]' : 'h-9 min-w-9 text-xs';
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full px-1.5 font-bold ${dims} ${ballTone(ball)}`}
      title={describeBall(ball)}
      aria-label={describeBall(ball)}
    >
      {ball.label === '.' ? '•' : ball.label}
    </span>
  );
}
