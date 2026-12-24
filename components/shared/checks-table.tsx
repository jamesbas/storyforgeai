const ROWS = [
  {
    check: "Physics checks",
    when: "While scene cards and prompts are written",
    looksAt: "The words",
    finds: "Poses or contact a body could not manage. Fixes the plain ones and suggests fixes for the rest.",
  },
  {
    check: "Check keyframes",
    when: "After the images are made, before the clips",
    looksAt: "The images",
    finds:
      "Missing or extra people, or the wrong place, seat, clothing or key action. With Physics checks on, also " +
      "someone loose who should be held, or an object with the wrong person.",
  },
  {
    check: "QC agent",
    when: "After a scene has finished rendering",
    looksAt: "The start and end images, not the clip",
    finds: "An overall grade: likeness, continuity with the scene before, framing, garbled text and visual glitches.",
  },
] as const;

/** What each automatic check is for, side by side. Shared so Project settings and Help cannot disagree. */
export function ChecksTable() {
  return (
    <div className="overflow-x-auto" role="region" aria-label="What each check does" tabIndex={0}>
      <table className="w-full min-w-[34rem] text-left text-xs" data-testid="checks-table">
        <thead>
          <tr className="text-slate-400">
            <th scope="col" className="py-1.5 pr-4 font-medium">Check</th>
            <th scope="col" className="py-1.5 pr-4 font-medium">When it runs</th>
            <th scope="col" className="py-1.5 pr-4 font-medium">What it looks at</th>
            <th scope="col" className="py-1.5 font-medium">What it finds</th>
          </tr>
        </thead>
        <tbody className="text-slate-300">
          {ROWS.map((row) => (
            <tr key={row.check} className="border-t border-white/10 align-top">
              <th scope="row" className="whitespace-nowrap py-1.5 pr-4 font-semibold">{row.check}</th>
              <td className="py-1.5 pr-4">{row.when}</td>
              <td className="py-1.5 pr-4">{row.looksAt}</td>
              <td className="py-1.5">{row.finds}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}