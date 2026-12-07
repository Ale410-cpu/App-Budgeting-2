export function MetricCard({ label, value, delta, subValue }: { label: string; value: string; delta: string; subValue?: React.ReactNode }) {
  return (
    <article className="metric-card">
      <span className="metric-label">{label}</span>
      <strong className="metric-value">{value}</strong>
      {subValue && (
        <span style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '2px', display: 'block', fontWeight: 500 }}>
          {subValue}
        </span>
      )}
      <span className="metric-delta">{delta}</span>
    </article>
  );
}
