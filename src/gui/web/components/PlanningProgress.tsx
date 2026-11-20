import { planningProgress } from '../runText.ts'

export function PlanningProgress({ title, progress }: { title: string; progress: { done: number; total: number } | null }) {
  const { label, value, max } = planningProgress(progress)
  return (
    <section className="card">
      <h2>{title}</h2>
      {value === null || max === null ? (
        <progress aria-label={label} />
      ) : (
        <progress value={value} max={Math.max(max, 1)} aria-label={label} />
      )}
      <p role="status" className="muted">
        {label}
      </p>
    </section>
  )
}
