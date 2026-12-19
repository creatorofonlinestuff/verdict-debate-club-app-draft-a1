import { useEffect, useMemo, useState } from 'react';
import { daysSinceDate, greetingFor, isSameLocalDay } from '../lib/time-greeting';

function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function TimeGreeting({ displayName, activeGoal, skillFocus, debates }: {
  displayName?: string;
  activeGoal?: string;
  skillFocus?: string;
  debates: { debated_on: string }[];
}) {
  const now = useNow();
  const greeting = useMemo(() => {
    const debatesToday = debates.filter(debate => isSameLocalDay(debate.debated_on, now)).length;
    const daysAgo = debates
      .map(debate => daysSinceDate(debate.debated_on, now))
      .filter((days): days is number => days !== null)
      .sort((a, b) => a - b)[0];
    return greetingFor({
      now, displayName, activeGoal, skillFocus, debatesToday,
      lastPracticeDaysAgo: daysAgo ?? null,
    });
  }, [now, displayName, activeGoal, skillFocus, debates]);
  const clock = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return <section className="dashboard-intro time-greeting" data-daypart={greeting.dayPart} aria-labelledby="timeGreetingHeading">
    <div>
      <span className="date-chip">{greeting.kicker}</span>
      <h2 id="timeGreetingHeading">{greeting.salutation}</h2>
      <p className="greeting-headline">{greeting.headline}</p>
      {(activeGoal || skillFocus) && <p className="greeting-detail">{greeting.detail}</p>}
      <p className="greeting-prompt"><span aria-hidden="true">{greeting.icon}</span>{greeting.prompt}</p>
    </div>
    <div className="intro-mark" aria-hidden="true">V<span>✳</span></div>
    <span className="greeting-clock" aria-label={`Current time ${clock}`}>{clock}</span>
  </section>;
}
