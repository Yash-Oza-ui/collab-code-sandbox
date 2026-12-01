# US-53 line authors in Open rooms

**Proposed decision — drop FR30 for Sprint 6.** Team agreement in Slack #dev is pending. This record covers US-53, FR30, CR14, NFR1, NFR2 and FR32.

## Feasibility

FR30 covers present lines in all five modules, including read-only views. A line can contain edits by several people. The current roster supplies member IDs and display names, but no server-verified association between a document's Yjs client ID and a member, or an authoritative attribution colour. Module ownership identifies who may edit now. It does not establish who inserted existing text. Awareness is client-supplied. None of these is sufficient evidence to label a line.

A build would need an agreed server contract that binds document authors to members without parsing documents at the relay, a rule for mixed-author lines, and a Monaco decoration that falls back to “author unknown” whenever provenance cannot be established. Retaining deleted payloads alone establishes no identity. Dropping this low-priority feature avoids the additional contract and testing cost. FR30 blocks no other story.

## Measurement and deleted content

[T-21](t21-yjs-gc.md) measured edit-sync p95 of 4.37 ms with GC on and 3.22 ms with GC off. After 10,000 synthetic edit cycles, retaining deleted payloads increased encoded size from 277,398 to 384,054 bytes. Those payloads are sent to new joiners while retained and are deleted with the room under FR32. Runs and exports use current visible text.

In the [independent five-module growth run](../../tests/load/sample-results/us53-gc-growth.json), the same 42,758 visible bytes produced 277,398 bytes with GC on and 378,658 with GC off. Median fresh-client state application took 21.883 and 46.339 ms respectively. The benchmark process used 12.98 and 13.47 MiB of heap respectively. This synthetic single-process measurement excludes network transport and browser rendering.

The [independent T1-O run](../../tests/load/sample-results/us53-T1-O-attribution.json) used 10 users, five modules, retained document data and verified write checks. All 1,250 expected observations arrived. Edit-sync p95 was 6.61 ms against the 200 ms limit. The eleventh join was refused. The recommendation rests on identity and retention costs. Latency met the target.

## Closure

After the team records its decision in #dev, name the participants and link the agreement here. If drop is confirmed, request Het’s review and Femina’s measurement check, then close #253 as not planned after merge and notify Yash for T-26.
