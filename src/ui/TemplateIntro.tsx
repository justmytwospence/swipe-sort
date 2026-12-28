import type { ReactNode } from "react";
import type { PileTemplate } from "@/domain/pile-template";
import { copyForUnit } from "./copy";
import { Cover } from "./Cover";
import type { Poster } from "./PublicShelf";
import "./public.css";
import "./template.css";

const SAMPLE = 6;

/** What a template asks and of what: the top of its page, and the exact preview its creator approves. */
export function TemplateIntro({ template: t, poster, children }: { template: PileTemplate; poster: Poster; children?: ReactNode }) {
  return (
    <div className="pub-body">
      <header className="pub-head">
        <p className="eyebrow">
          {copyForUnit(t.unit).count(t.entries.length)} to rank{t.creator && ` · from ${t.creator}`}
        </p>
        <h1 className="pub-h1">{t.title}</h1>
        <p className="pub-q">{t.question}</p>
        {t.instructions && <p className="tpl-instructions">{t.instructions}</p>}
      </header>
      {children}
      <ul className="tpl-sample" aria-label={t.entries.length > SAMPLE ? "Some of them" : "All of them"}>
        {t.entries.slice(0, SAMPLE).map((e) => {
          const url = e.art && poster(e.art);
          return (
            <li key={e.id}>
              <Cover image={url ? { url, color: null, width: null, height: null } : null} title={e.name} author={e.subtitle || undefined} eager />
              <span className="tpl-name serif">{e.name}</span>
              {e.subtitle && <span className="pub-by">{e.subtitle}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
