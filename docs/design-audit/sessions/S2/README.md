# Session 2 — small screens and touch controls

Baseline environment: desktop browser in mobile emulation, portrait viewport 360 × 800; browser name not recorded. The reviewer also checked the native colour picker on mobile. That comparison does not establish physical touch accuracy for earlier tasks.

| Task | Reviewer observation |
| --- | --- |
| Touch Panel, portrait, first impression | The layout looked fine to the reviewer at the emulated width. This was a visual impression, not a measured overflow check. |
| Scene selector, portrait | Presentation was easy to select, and the selector displayed “Presentation” after it closed. |
| Fader, portrait | The reviewer found the thumb easy to move in desktop mobile emulation and reported a level of 10 after releasing it. |
| Stepper, portrait | From 10, the reviewer saw 15 and then 20; the fader thumb moved up as the level increased. |
| Palette preset, portrait | After pressing Green, the reviewer saw the indicator below the presets turn green and the Green preset button itself highlight. |
| Native colour picker, desktop vs mobile | On desktop the picker had no visible X or Cancel, but clicking outside dismissed it easily. On mobile the picker looked different and offered Cancel and Set. The mobile buttons were observed; their effects were not tested in this step. |
| Mobile review notice | The notice appeared at the top with a visible X in the corner. The reviewer dismissed it by pressing roughly on the X. Tap count and hit-area dimensions were not measured. |
| Scene list, mobile landscape | All three options appeared together in the middle of the page and looked fine to the reviewer. Longer lists were not tested. |
| Workbench bindings, mobile portrait | The reviewer could see the `PreviewScene` fields clearly in portrait. |
| Draft binding, mobile portrait | The blue “changed” tag was visible, but stacked values made it harder to distinguish one binding row from the next. The reviewer anticipated more difficulty with many bindings; a long list was not tested. Compare the current tag with the tag plus a subtle background on the edited row in Session 4. |
| Revert, mobile portrait | The warning before reverting was clear and helpful. After confirming, the reviewer did not notice feedback near the Revert control and scrolled back up to verify that the “changed” tag was gone. This records what was noticed, not that no feedback was rendered. |
| Reset simulated controls, mobile portrait | The reset button turned blue after the tap. The reviewer noticed no other immediate indication that the reset had run. After scrolling back, they saw scene `Welcome` and level `40`, confirming both values had returned to their defaults. |

**Closing priority — navigation while scrolled.** The reviewer had to scroll back to the top to use the navigation and would prefer it to remain available. For Session 4, compare the current layout with a compact sticky navigation bar. Start partway down the same long page and check whether the reviewer can switch pages without scrolling back. Check portrait and landscape for loss of usable space or obscured content and keyboard focus. This is a comparison candidate, not an approved layout change.
