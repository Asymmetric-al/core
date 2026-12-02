export function WorkerStory({ description }: { description: string }) {
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-5 sm:p-6">
      <h3 className="text-lg font-semibold text-foreground">The mission</h3>
      <p className="leading-relaxed text-muted-foreground">{description}</p>
    </section>
  );
}
