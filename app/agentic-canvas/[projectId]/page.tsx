import { AppShell } from "@/components/shell/app-shell";
import { AgenticCanvas } from "@/components/agentic-canvas/agentic-canvas";

export default async function AgenticCanvasPage(props: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ requirements?: string }>;
}) {
  const params = await props.params;
  const search = await props.searchParams;
  return (
    <AppShell>
      <AgenticCanvas
        projectId={params.projectId}
        findRequirementsOnLoad={search.requirements === "find"}
      />
    </AppShell>
  );
}
