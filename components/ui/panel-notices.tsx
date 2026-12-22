import { Alert } from "@/components/ui/alert";

// What a detail panel says when it cannot show its whole truth. A failed read
// is not an empty panel, and a capped read is not the whole list.

export function PanelUnavailable({ title, what }: { title: string; what: string }) {
  return (
    <section className="flex flex-col gap-4 border-t border-rule pt-6">
      <h2 className="text-xl font-bold text-ink">{title}</h2>
      <Alert tone="error">
        We couldn’t load {what} just now. Refresh the page to try again — nothing has been changed.
      </Alert>
    </section>
  );
}

export function CappedNotice({ children }: { children: string }) {
  return <p className="max-w-prose text-sm text-ink-muted">{children}</p>;
}
