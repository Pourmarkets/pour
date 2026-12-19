export default function RootLoading() {
  return (
    <div className="pour-page" data-tone="paper" aria-busy="true" aria-label="Loading page">
      <div className="mx-auto w-full max-w-[1240px] px-6">
        <div className="h-10 w-56 animate-pulse rounded-xl bg-[var(--raise)]" />
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <div className="h-56 animate-pulse rounded-3xl bg-[var(--raise)]" />
          <div className="h-56 animate-pulse rounded-3xl bg-[var(--raise)]" />
        </div>
      </div>
    </div>
  );
}
