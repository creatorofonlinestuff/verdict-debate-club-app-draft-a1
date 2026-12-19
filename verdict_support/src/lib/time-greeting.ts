// Time-aware, personalised greeting for the workspace. Pure and deterministic
// so it can be unit tested with fixed dates; the UI passes the live clock.

export type DayPart = 'late-night' | 'early-morning' | 'morning' | 'midday' | 'afternoon' | 'evening' | 'night';

export type GreetingInput = {
  now: Date;
  displayName?: string;
  activeGoal?: string;
  skillFocus?: string;
  debatesToday?: number;
  lastPracticeDaysAgo?: number | null;
};

export type TimeGreeting = {
  dayPart: DayPart;
  dayPartLabel: string;
  kicker: string;
  salutation: string;
  headline: string;
  detail: string;
  prompt: string;
  icon: string;
};

export function dayPartOf(hour: number): DayPart {
  if (!Number.isFinite(hour) || hour < 0 || hour >= 24) return 'afternoon';
  if (hour < 5) return 'late-night';
  if (hour < 7) return 'early-morning';
  if (hour < 11) return 'morning';
  if (hour < 14) return 'midday';
  if (hour < 18) return 'afternoon';
  if (hour < 22) return 'evening';
  return 'night';
}

const DAY_PART_META: Record<DayPart, { label: string; opening: string; icon: string; headlines: string[] }> = {
  'late-night': {
    label: 'Late night',
    opening: 'Still awake',
    icon: '☾',
    headlines: [
      'Late hours make bold claims. Write them down and test them tomorrow.',
      'Quiet hours are good for one honest reflection.',
      'If you are debating yourself at this hour, you are already thinking like a debater.',
    ],
  },
  'early-morning': {
    label: 'Early morning',
    opening: 'Early start',
    icon: '◐',
    headlines: [
      'A clear head is a debating advantage. Use it.',
      'First thoughts are worth keeping. Capture one before the day fills up.',
      'Early rounds reward preparation over speed.',
    ],
  },
  morning: {
    label: 'Morning',
    opening: 'Good morning',
    icon: '☀',
    headlines: [
      'A claim you can state simply is a claim you can defend.',
      'Mornings are for definitions: know what you are actually arguing.',
      'Start with one tension you want to resolve today.',
    ],
  },
  midday: {
    label: 'Midday',
    opening: 'Good afternoon',
    icon: '◑',
    headlines: [
      'Midday is a good time to stress-test an argument you like.',
      'Halfway through the day: what is the strongest objection to your view?',
      'A short round now beats a long one at midnight.',
    ],
  },
  afternoon: {
    label: 'Afternoon',
    opening: 'Good afternoon',
    icon: '◒',
    headlines: [
      'Afternoons are for clash: put your argument against its best reply.',
      'The best rebuttal starts by steelmanning the other side.',
      'One more round and the pattern starts to show.',
    ],
  },
  evening: {
    label: 'Evening',
    opening: 'Good evening',
    icon: '☾',
    headlines: [
      'Evening rounds are where reflections settle.',
      'Weigh your day: what was the strongest point you heard?',
      'Close the loop: note one thing you would say differently.',
    ],
  },
  night: {
    label: 'Night',
    opening: 'Good evening',
    icon: '✦',
    headlines: [
      'Winding down is part of the practice. Save one question for tomorrow.',
      'A late reflection is worth more than a late grind.',
      'Park the debate here and let your ideas settle overnight.',
    ],
  },
};

const firstNameOf = (value?: string) => (value ?? '').trim().split(/\s+/)[0] ?? '';

function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getFullYear(), 0, 0);
  const current = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.floor((current - start) / 86_400_000);
}

function dayPartLabel(date: Date): string {
  return date.toLocaleDateString(undefined, { weekday: 'long' });
}

/**
 * Whole days between a stored date (YYYY-MM-DD or ISO timestamp) and today,
 * compared at local noon so time zones and DST never shift the count.
 */
export function daysSinceDate(dateText: string, now: Date): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateText ?? '').trim());
  if (!match) return null;
  const then = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  if (Number.isNaN(then.getTime())) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  return Math.max(0, Math.round((today.getTime() - then.getTime()) / 86_400_000));
}

export function isSameLocalDay(dateText: string, now: Date): boolean {
  return daysSinceDate(dateText, now) === 0;
}

/**
 * Compose the greeting. Personalisation layers, in priority order:
 * time of day -> learner name -> today's practice -> active goal -> skill
 * focus -> last practice recency. Headlines rotate by day so they stay fresh
 * but stable within a day.
 */
export function greetingFor(input: GreetingInput): TimeGreeting {
  const now = input.now instanceof Date && !Number.isNaN(input.now.getTime()) ? input.now : new Date();
  const dayPart = dayPartOf(now.getHours());
  const meta = DAY_PART_META[dayPart];
  const firstName = firstNameOf(input.displayName);
  const headline = meta.headlines[dayOfYear(now) % meta.headlines.length];
  const salutation = firstName ? `${meta.opening}, ${firstName}.` : `${meta.opening}.`;

  const practicedToday = (input.debatesToday ?? 0) > 0;
  const daysAgo = input.lastPracticeDaysAgo;
  let prompt: string;
  if (practicedToday) {
    prompt = 'You already practised today - a two-line reflection will make it stick.';
  } else if (daysAgo === null || daysAgo === undefined) {
    prompt = 'Record your first debate or add one observation to begin your evidence trail.';
  } else if (daysAgo >= 7) {
    prompt = `It has been ${daysAgo} days since your last recorded practice. Ten minutes rebuilds the thread.`;
  } else if (daysAgo >= 3) {
    prompt = `It has been ${daysAgo} days since your last recorded practice. A short round fits right here.`;
  } else {
    prompt = 'Pick one motion and give it fifteen focused minutes.';
  }

  let detail = 'Your strongest next step starts with noticing what you are learning.';
  if (input.activeGoal) {
    detail = `Your current goal: “${input.activeGoal}”. One small step today counts.`;
  } else if (input.skillFocus) {
    detail = `You have been focusing on ${input.skillFocus}. Today is another chance to gather evidence.`;
  }

  return {
    dayPart,
    dayPartLabel: dayPartLabel(now),
    kicker: `${dayPartLabel(now)} ${meta.label.toLowerCase()} · your practice, your pace`,
    salutation,
    headline,
    detail,
    prompt,
    icon: meta.icon,
  };
}
