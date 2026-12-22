import Link from "next/link";

/** The "Next" control of a keyset-paged admin list. */
export function NextPageLink({ href, enabled }: { href: string; enabled: boolean }) {
  return (
    <Link
      href={href}
      aria-disabled={enabled ? undefined : true}
      prefetch={enabled ? undefined : false}
      className={
        "inline-flex h-11 items-center border px-4 text-base font-semibold " +
        "whitespace-nowrap transition-colors duration-[var(--dur-fast)] ease-brand " +
        (enabled
          ? "border-rule bg-surface text-ink hover:border-ink hover:bg-shell"
          : "cursor-not-allowed border-rule bg-surface text-ink-muted")
      }
    >
      Next
    </Link>
  );
}
