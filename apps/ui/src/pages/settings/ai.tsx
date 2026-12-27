import { useApp } from "../../app/store.ts";
import { Empty } from "../../kit/basic.tsx";
import { agentName, shared, words } from "./text.ts";

// Temporary sibling file. Remove ai.tsx when line 4 supplies ./ai/index.tsx.
export default function AiSettings({ openImport }: { openImport?: boolean }) {
  const agents = useApp((s) => s.agents);
  return (
    <>
      <h2>{openImport ? words.aiImport : shared.agent}</h2>
      <div className="gp">
        {agents.size ? (
          [...agents.keys()].map((id) => (
            <div className="sr" key={id}>
              {agentName(id)}
            </div>
          ))
        ) : (
          <Empty>{words.aiEmpty}</Empty>
        )}
      </div>
    </>
  );
}
