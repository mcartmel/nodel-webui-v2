# Session 1 — desktop review

Allow about 20 minutes. Use your normal desktop browser at 100% zoom. The links below use localhost; on another workstation substitute the Nodel host address. Write first impressions before consulting the earlier audit findings. Only the two Design Audit nodes are test fixtures; do not edit or call actions on other nodes.

1. **Find the node.** Open the [node list](http://127.0.0.1:8086/nodes.html) and locate Design Audit Workbench. What drew your eye first? Was the route to the node clear?
2. **Edit a parameter.** Open [Workbench](http://127.0.0.1:8086/nodes/DesignAuditWorkbench/nodel.html) → Config → Parameters. Change the room label to `East Gallery Preview`, save, then restore `East Gallery Presentation Space` and save. Leave mode `Welcome` and captions on. Note how you distinguished an editable field, the primary action and a saved result.
3. **Inspect bindings.** In Config → Bindings filter for `PanelMode`, then clear the filter and find `OptionalLevel`. Compare the configured and unassigned rows. Start an edit on an unassigned row, then revert without saving. Note whether you could distinguish a draft from a saved assignment. Baseline: `PreviewScene` → Touch Panel `SetMode`, `PanelMode` ← Touch Panel `Mode`, both `OptionalLevel` rows unassigned.
4. **Recover from an error.** In Activity → Actions & Signals on the Workbench, open the label-preview action. Submit `invalid`, then `East Gallery Preview`; look for the validation message and subsequent status. Use `ResetPreview` afterwards. Observe the Recipe toolbar too, without editing recipe files.
5. **Compare appearance.** Switch themes and revisit the same Config rows and Activity toolbar. Open the [touch panel](http://127.0.0.1:8086/nodes/DesignAuditTouchPanel/index.html) on desktop for a visual comparison only; physical touch testing belongs to Session 2. Identify one pattern to keep and one to compare in Session 4. Restore your original theme. If a task fails, record where and move on rather than changing the setup.

## Single return sheet

Exact desktop environment, viewport and starting theme: not recorded.

| Task | First thing noticed | Clear or confusing, and why? | Operator consequence or screenshot | Done / blocked / not tested |
| --- | --- | --- | --- | --- |
| Node list | “add node here” was the most prominent element. | The reviewer quickly scanned down the list and found the Workbench link. | No difficulty finding the target was reported. | Done |
| Parameters | The room-label field looked similar to the dropdown bar. | Clicking clarified it was editable. The reviewer recalls a green popup at the top right that likely said “saved”; the node reloaded shortly afterwards and Parameters collapsed. | The new label persisted, but there was little time to read the confirmation, and checking the value required reopening Parameters. The reviewer wanted a smoother return after reload. | Done; reviewer confirmed the changed value and restored the original label. |
| Bindings | The “wired” `PreviewScene` row was easy to spot. | The destination node and action identified the saved binding. The blue “changed” tag stood out on the mostly white interface and disappeared on revert. | The reviewer suggested highlighting the whole edited row to help locate it in long lists or on smaller screens. Those contexts were not tested here. | Done; reviewer observed revert feedback. |
| Error and recovery | A red box appeared directly below the action field. | The failure was apparent, but the full script traceback felt overly technical. After correcting the label, the red box disappeared and the running-person icon turned green. | The reviewer interpreted the green icon as confirmation that the action had been called. | Recovery observed; preview reset pending. |
| Light vs dark / touch panel on desktop | The selected blue Activity tab stood out against the neutral page in both themes. On the desktop Touch Panel, the fader in the middle caught the reviewer's eye immediately, mainly because of its colour. | In the Recipe toolbar, Save and Delete looked unavailable in both themes; the other buttons looked usable. | Save and Delete could look more clearly disabled in light mode. Fader prominence was observed, not judged good or bad. | Activity and Recipe comparison done; desktop Touch Panel first impression recorded. |

Touch Panel outline observation (desktop): button outlines conveyed pressability even when buttons were far apart. The fader thumb was recognizable to this reviewer because its function was familiar. The outer perimeter of the fader seemed stronger than necessary; after switching themes, the reviewer judged its prominence about the same in light and dark. This was not a criticism of the thumb or button outlines.

### Closing feedback — priorities for comparison, not approved changes

- **Parameters:** nested sections relied on repeated outlines, and editable fields did not stand out enough from their containers. Compare the same form with one inner section border removed, keeping field and focus styling unchanged. Judge whether the room-label field is easier to locate without losing the grouping. If grouping becomes unclear, try spacing or a subsection heading separately. Do not generalize this to removing button outlines: those helped identify touch targets.
- **Dark theme:** the current VS Code-like grey is acceptable. The reviewer was curious whether a darker or black canvas would improve perceived contrast and did not mind the neon-like accent colours. Compare canvas tones on otherwise identical screens, keeping surface, text, control and accent colours fixed. Check canvas-to-panel separation separately from text, field-boundary and focus contrast; this is a preference to explore, not a reported WCAG failure or a request to desaturate the palette.

Keep: visible text identifying unsaved edits and distinct button outlines. · Compare next: (1) tag alone versus the same tag plus a subtle row highlight, using one edited row among many at desktop and narrow widths; distinguish edited and selected rows. (2) Current versus quieter fader perimeter, keeping thumb, track, buttons and focus indication unchanged. · Starting values restored or outstanding changes: ___

Restoration record: room label restored; Workbench preview reset not confirmed. The Touch Panel reset in S2 is separate.

Preparation evidence: the three linked HTML routes returned HTTP 200; the Workbench parameter and binding configuration was read back after seeding. This does not establish rendered usability or action delivery.
