"use client";

import Link from "next/link";
import { ArrowDown, ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { Workbench } from "../atlas/chatt/workbench";
import { FlowMap } from "../demo/builder/canvas/flow-map";
import { stages, type StageId } from "../demo/builder/canvas/stages";
import { ConversationMap } from "./conversation-map";
import styles from "./rosa.module.css";

export function RosaWorkspace() {
  const [stage, setStage] = useState<StageId>("prompt");
  const selected = stages[stage];

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1>Rosa kartan och provchatten</h1>
        <nav className={styles.nav} aria-label="På den här sidan">
          <a href="#flode">Samtalsflödet</a>
          <a href="#karta">Rosa kartan</a>
          <a href="#provchatt" className={styles.tryChat}>Prova chatten <ArrowDown size={16} aria-hidden /></a>
        </nav>
      </header>

      <div className={styles.maps}>
        <div id="flode" className={styles.conversation}>
          <ConversationMap />
        </div>
        <section id="karta" aria-labelledby="rosa-map-title" className={`init-shell ${styles.atlas}`}>
          <div className={styles.mapHeading}>
            <h2 id="rosa-map-title">Rosa kartan</h2>
            <Link href={`/atlas?steg=${stage}`} prefetch={false}>
              Öppna hela Atlas <ArrowUpRight size={16} aria-hidden />
            </Link>
          </div>
          <FlowMap active={stage} onSelect={setStage} plan={null} />
          <div className={styles.detail} aria-live="polite">
            <h3>{selected.title}</h3>
            <p>{selected.detail}</p>
          </div>
        </section>
      </div>

      <div id="provchatt" className={styles.chat}>
        <Workbench onSelectStage={setStage} />
      </div>
    </main>
  );
}
