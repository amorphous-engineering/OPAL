# Records

What each record offers in each state. `CLAUDE.md` has the rules. This table applies them. When a record gains a state or an action, change this file in the same commit.

"Primary" is the one prominent action, shown only to someone who can use it. When the next step is blocked, it shows inert with the reason. "EDIT" lists what is still pencil. "MORE" holds exceptional acts. Anything not listed is absent, and the server refuses it.

A reason is required where this file says so. Elsewhere it is optional, and nobody is forced to fill it in.

## Attachments

A file follows the pencil of its record. Removing a file, or changing its kind or note, is open while the record is pencil and refused afterwards. There is no strike for a file: a wrong one gets a note beside it.

| Record | Files can change | New files |
|---|---|---|
| Purchase order | Draft | Every state |
| Issue | Pending, and In work for a file added after the signature | Every state except Void |
| Requirement | Draft, Preliminary | Draft, Preliminary, Baselined |
| Risk | Open, if never accepted or realized | Open, Accepted |
| Stock record | Never | Every state |
| Procedure template | Draft, Released | Draft, Released |
| Execution, step, note | See Execution | See Execution |
| Procedure step image | As its template | As its template |

No other record can own a file. A new record type gets files by declaring its rule here and in code.

## Purchase order

| State | The page answers | Primary | Also | EDIT | MORE |
|---|---|---|---|---|---|
| Draft | Is this ready to send? | PLACE ORDER | | Everything: supplier, reference, dates, destination, notes, lines | DISCARD (deletes, because nothing refers to a draft) |
| Ordered | What is coming and when? | RECEIVE (blank receive rows on the page) | Add note, attachment, charge | Supplier reference, promised date, destination | AMEND LINE, ADD LINE, CANCEL LINE, PUT ON HOLD, CANCEL ORDER |
| Partial | What is still outstanding? | RECEIVE | Add note, attachment, charge | Supplier reference, promised date, destination | AMEND LINE, ADD LINE, CANCEL LINE (outstanding quantity only), PUT ON HOLD, CLOSE SHORT |
| On hold | Why is it held, and is it still coming? | RESUME | Add note, attachment | | CANCEL ORDER or CLOSE SHORT |
| Received | What did we get and what did it cost? | | Add note, attachment, charge | | COPY TO NEW DRAFT |
| Closed short, Cancelled | What happened to it? | | Add note, attachment, charge if anything arrived | | COPY TO NEW DRAFT |

- A charge on a draft can be removed. A charge on a placed order is struck, with a reason, by a person. It stays listed with who, when and why, and leaves the total. Receipt rows never change.
- Each charge on a placed order has STRIKE under its row's MORE. A reason is required, a person does it, and the charge stays listed and leaves the total.
- ADD LINE on a placed order is human only, as AMEND LINE and CANCEL LINE are. On a draft, an API token can add a line.
- AMEND LINE and CANCEL LINE keep the old value on the line, struck through, with the new value, who, when and why. A reason is required.
- The supplier never changes after placing. Cancel and copy to a new draft.
- An order never returns to draft after placing. Its placing date never clears.
- Cancelling every open line does not make an order Received. It closes short, or cancels if nothing arrived.
- Header changes after placing show old and new in History on the page.

## Issue

| State | The page answers | Primary | Also | EDIT | MORE |
|---|---|---|---|---|---|
| Pending, holding work | What is wrong, what is held, what do we do? | EDIT, where the disposition is filled in and signed | Add comment, attachment | Title, description, should be, is, type, priority, assignee, links, widen containment (on a hold anchored to a step, needs `issue.disposition` and a note, because a wider scope stops holding that step), disposition type and rationale, SIGN DISPOSITION (needs `issue.disposition`) | NARROW CONTAINMENT (needs `issue.disposition`, note required), VOID (needs `issue.disposition`, reason required) |
| Pending, non-conformance holding nothing | What is wrong, and what do we do with it? | EDIT, where the disposition is filled in and signed | Add comment, attachment | As above | VOID (reason required) |
| Pending anomaly, task or improvement | What is it, and who has it? | START WORK | Add comment, attachment | As above, without the disposition | VOID (reason required) |
| In work | What is being done? | SUBMIT FOR REVIEW (an issue that takes a disposition needs a signed one, and every redline of the issue finished, unless its work order has ended) | Add comment, attachment | Root cause, corrective action, procedure revision, priority, assignee, + PART (adds a link, none comes off), + REDLINE, and the disposition while none is signed | VOID, while no disposition is signed |
| In review | Is this finished? | SIGN OFF (needs `issue.approve`; a linked procedure revision must be released) | RETURN (reason required), add comment, attachment | | |
| Done | What happened, and who signed? | | Add comment, attachment | | REOPEN (needs `issue.approve`, reason required) |
| Void | Why was this struck? | | Add comment | | |

- Raising needs only a title. Everything else can be filled in later, and an issue raised from a step carries its run, step and person.
- An issue on a work order is in the project of that work order. An issue in work keeps its project, except to take the project of the work order it is on or goes on. A work order changes its project only after its issues are off it. An issue raised at a step, or void, cannot leave, so its work order stays in its project.
- A non-conformance takes a disposition whether or not it holds work, and so does any issue that holds work. Signing it starts the work, and the issue cannot close without it. A non-conformance that holds nothing holds nothing after its disposition either.
- The type decides the flow, so it can change only until work starts or a disposition is signed.
- The observation is pencil while Pending. Once the work starts it is frozen, and a signed disposition freezes the disposition too. A signed or done issue cannot be voided.
- In review nothing is edited, because the page waits on a signature. RETURN comes first. The server takes one exception: a corrective action that is still blank, because the sign-off waits for it.
- A part link can be added while Pending or In work, because investigation is when another affected part turns up. It comes off only while Pending. In review, Done and Void take no new link.
- A risk link also obeys the risk, from either page: a realized or closed risk takes no new line, and an accepted, realized or closed risk loses none. The risk links of an issue in review, done or void stay as they are, from either page: it takes no new one, it loses none, and a risk with such a link is closed, not deleted.
- The containment of an issue in review or done does not change. RETURN or REOPEN comes first.
- Moving the boundary of a hold off an unfinished step releases that step, so it takes what narrowing takes. Setting a first boundary adds a hold and stays open.
- A void issue shows its title struck through and its reason at the top. It has no controls except a comment.
- Disposition fields sit behind EDIT until someone opens them. View mode shows a draft as facts.
- Rework and repair on a work order are written as redlines: WRITE REDLINE is the move while the Correction row is blank. Signing a rework or repair without one asks once, inline, because the hold lifts and nothing is reworked on the work order.
- Signing the disposition releases the issue's draft redlines with it, so the hold passes straight to the redline gate. Correction lists every redline with its state, and who finished it.
- Corrective action is what stops it happening again. It may link a procedure: the next version after the one released when it was linked. The issue cannot close until that version is released.

## Execution (work order)

| State | The page answers | Primary | Also | EDIT | MORE |
|---|---|---|---|---|---|
| Cut | What do I do first? | COMPLETE or SIGN OFF on the current step | Clock in, add note | Project, priority, dates | VOID (reason required) |
| In work | Where are we, and what is next? | COMPLETE or SIGN OFF on the current step | Clock in or out, note, + ISSUE (new tab), + REDLINE, SKIP (reason required) | Project, priority, dates | CLOSE SHORT (needs `execution.closeShort`, reason and linked issue required) |
| In work, held | What is stopping us? | The issue that holds the step | Note, + ISSUE, comment | Project, priority, dates | CLOSE SHORT |
| Completed | What was done, by whom? | REPORT | Add note, comment | | |
| Void, Closed short | Why did it stop, and where? | REPORT | Add comment | | |

- A step with no declared sign-off has one action: COMPLETE. No dialog, no signature row. The row then shows the title struck through with initials and time. The printed traveler gives it a blank for initials, not a sign-off line.
- A short step has a title and nothing else: no instructions, pictures, parts, data fields, callouts or declared sign-off. It is derived from the content, never flagged. Its row is the number, the title and one box, and the box is COMPLETE. The box is empty on every open step, the current one too, and only a press on the box itself completes the step. It shows inert with the reason only on the step the work is waiting on. An operation of short steps is a checklist, on screen and on the printed traveler, where a run of them prints as tick rows with a blank for initials.
- A step with declared sign-offs shows a slot for each. Pressing SIGN OFF is the attestation, with no dialog. Two slots need two different people.
- When only one person is there, whoever signed an earlier slot may WAIVE a later one with a reason, if they could otherwise sign it: the slot's role and any hold still apply. The slot then reads "waived: reason, name, time" on the run view and the report, never as a signature. A waiver cannot be changed or removed; a correction is a note on the step.
- Only the current step of the current operation is open by default, unless it is short: a short step stays one row, and its notes box, file, SKIP and + ISSUE are one click behind the row. Others are one click away. SKIP and + ISSUE appear on the open step.
- When a whole operation waits on another, its row says AFTER OP and its steps do not repeat it. A step shows what only it waits on, such as the step before it in a strict sequence.
- SKIP on a step with required data or a declared sign-off needs `execution.skipRequired`, or every role its slots name. Once the work is done and waits on sign-off, or a slot is signed, SKIP is gone: sign it, or close the work order short.
- A contingency OP is optional until someone completes or skips one of its steps. From then on the order completes only when the OP is finished or skipped.
- Completed steps never reopen. A correction is a note or a redline.
- A redline is written as a draft, dashed, in place above the OP it gates. The floor sees it and cannot claim, note, consume at, name a unit on, remove a component at or complete it. EDIT rewrites it and DELETE DRAFT removes it, also once its issue is void. Signing its issue's disposition releases it; one written after that is released on the work order (RELEASE, needs `issue.disposition`). Released, it is pen: no edit, no delete. Until it is finished, the OP it gates does not complete and takes no signature.
- A redline may replace lines of the host OP's planned kit. Once released, the line reads struck where it is planned and in the Material tab, with its replacement under it. Consumption already booked against the struck line stays on it. The published version never changes.
- The issues beside the work are grouped by when their hold is due: blocking now, due by the end of each OP (a hold bound to a later step names it), due by the end of the work order, then other open issues. Closed issues fold away.
- Capture fields are editable while a step is workable and read-only afterwards.
- Every quantity on the material tab shows its unit. Source is a search over stock of that part with stock on hand, defaulting to the oldest.
- The Material tab lists every part the order needs, and CONSUME PARTS there draws the procedure kit. A part planned at a step is drawn at that step, and its line on the tab names the step. A part in both is split: the tab draws the kit's quantity and the step draws its own. While the order is open, the tab also draws what a finished step still lacks, on a line of its own, and books it at that step. A line INTO a slot waits there until the slot has its unit. A skipped step asks for no parts beyond those drawn there before the skip.
- An OP that declares unit slots names the existing units the order acts on: a serialized stock record of the slot's part, or borrowed gear as text (what, serial, who lent it). Hardware the procedure did not list can be named as well. A unit is named or taken back while its OP is workable. Completing the OP puts the names on record; a correction is a note. A required slot left empty stops the OP, and skipping it takes what skipping required data takes.
- A unit stays named once material went into it or came out of it on that order.
- A kit line marked INTO a slot installs into the unit named there. A removal is a new line on the step: what came out of which unit, and where it went. It is offered where parts come off: a step that installs into a unit, and an OP that names units and has steps under it. An OP that only names units, such as a launch record, offers none. A serialized component may go back to stock under its own OPAL number. Lot and bulk parts are scrapped.
- Cutting a build reserves an OPAL number and a serial for each output, one per unit when the output is serialized. FINALIZE books them after the work order completes. With several outputs or units, the consumed components are recorded in the first one.
- While an undispositioned issue holds a work order, its output stays off the shelf: RECORD OUTPUT and FINALIZE are refused and name the issue.
- A unit's page lists every work order that named it, or an assembly it was in at the time, and counts the completed ones per procedure. Void and closed-short orders are listed and not counted.

## Procedure template

| State | The page answers | Primary | Also | EDIT | MORE |
|---|---|---|---|---|---|
| Draft, never published | What does this say so far? | EDIT, then PUBLISH inside edit mode | | Everything | DELETE |
| Released | What is the current released procedure? | START EXECUTION | Print, compare versions | EDIT DRAFT opens the draft with a visible DRAFT banner. PUBLISH lives there | OBSOLETE (reason required), CLONE |
| Obsolete | What was this, and why is it retired? | | Print, compare versions | | REINSTATE (reason required), CLONE |
| Version | What exactly did this version say? | START EXECUTION if current | Print, compare | | RESTORE TO DRAFT |

- Opening a template never opens an editor. Row tools (move, duplicate, delete) exist only in edit mode.
- An OP holds data fields or steps, not both: with steps, the data is recorded on them. The editor refuses the second one, and PUBLISH refuses an older draft that has both.
- Publishing an obsolete template is refused. Reinstating is a separate, deliberate act.
- Delete is offered only while no version exists. It is refused while an issue or a dataset names the template.

## Requirement

| State | The page answers | Primary | Also | EDIT | MORE |
|---|---|---|---|---|---|
| Draft, Preliminary | Is this ready to baseline? | BASELINE, inert with the reason until ready | Lint results, flow-down | All fields, parent, allocations | DELETE (if unreferenced), CANCEL (reason required) |
| Baselined | What is required, and is it verified? | REVISE | Record verification per allocation, which adds an entry with who and when | | CANCEL (reason required) |
| Superseded, Cancelled | What replaced this, or why was it dropped? | Link to the current revision | Allocations as they stood | | |

- A requirement with a baselined revision stays in its project, including through a draft of its next revision.
- Cancelling a draft of the next revision leaves the baseline in force, and that baseline can be revised again. The cancelled draft stays on record under its revision number, and the next revision takes the next number. While a draft is open, the baselined revision links to it in place of REVISE, and cannot be cancelled until the draft is. Live children of the cancelled draft move to the baseline in force and show STALE.
- A draft of the next revision changes nothing. The baseline in force keeps its allocations and children until the draft baselines. The draft page shows those allocations read-only, marked with the revision they stand on.
- When a revision baselines, the superseded revision's allocations stay as they stand, verifications included. Each part gets a new open allocation on the new revision with the same notes, and a person verifies it again. The new allocation shows how the part closed on the prior revision. An allocation marked not applicable does not carry.
- When a revision baselines, live children move to it and show STALE until someone edits or re-affirms them. Superseded and cancelled children keep the parent they had.
- A verification is recorded only against baselined text. A draft can still change, so its allocations offer no VERIFIED.
- A verification stays until someone takes it back with WITHDRAW VERIFICATION (a person, reason required). The allocation shows who verified, who withdrew, when and why.
- A verified allocation cannot be removed, nor can one with a withdrawn verification. Mark it not applicable.
- On a baselined requirement, only a person sets or removes a waiver or a not applicable.
- The notes of a verified allocation stay as verified. Withdraw the verification to change them.

## Risk

| State | The page answers | Primary | Also | EDIT | MORE |
|---|---|---|---|---|---|
| Open | What could go wrong, and what are we doing? | MARK REVIEWED | Link issues, add references | All fields, including score and disposition | ACCEPT (rationale required), CLOSE (reason required), DELETE if never accepted or realized, and no linked issue is in review, done or void |
| Accepted | Who accepted what, and is that still true? | MARK REVIEWED | Link issues, add references | Owner, narrative | WITHDRAW ACCEPTANCE (reason required, human only), MARK REALIZED (linked issue and reason required, human only), CLOSE (reason required, human only) |
| Realized | What did we forecast, and what happened? | Link to the issue | + NEW RISK for residual exposure | | CORRECT RECORD (reason required, logged) |
| Closed | Why did this close? | | | | REOPEN (reason required, human only if it was ever accepted) |

- History on the page shows every change to score, disposition or statement: old, new, who, when, and the note if one was given. CORRECT RECORD shows every field it changed, in the same way.
- A score change never withdraws an acceptance as a side effect. Withdraw first, then change the score.
- Realizing a risk is a commit, so it takes a person. An agent may prepare it by linking the issue. Realizing an accepted risk also needs a reason. The issue cannot be a void one.
- Reopening a closed risk that was accepted voids that acceptance, the same as withdrawing it. The stamps stay as the last acceptance, and accepting again is a new signature.
- A realized risk stays locked, with CORRECT RECORD as the deliberate way out. It does not change the rationale of a signed acceptance. This is the owner's decision, not a standard's: NASA and DoD guidance hands a realized risk to the issue process and is silent on editing.

## Part

| State | The page answers | Primary | Also | EDIT | MORE |
|---|---|---|---|---|---|
| Draft | What is this, and can it activate? | ACTIVATE, inert with blockers until ready | Print label | Everything, including tier and number | DELETE (if unreferenced) |
| Active | What is it, where is it, what uses it? | | Print label, receive stock, order, variant, REVISE (reason required, once copies exist) | Every field but the tier, unless a lock below holds it; BOM until copies exist | OBSOLETE (reason required) |
| Obsolete | What was this, and where was it used? | | Print label | | REINSTATE (reason required) |

- The part tag with QR stays at the top. Stock, procedure use and consumption all show on the part page.
- A BOM is pencil until copies exist: a stock record, a placed PO line, or a work order that outputs the part and was not voided. The stock record a voided work order reserved for its output is not a copy, so voiding the only cut unlocks the BOM. From then on the server refuses BOM changes. REVISE files a draft copy with the BOM under a new number, and the old part stays as it is, because its copies were built to it. Assemblies keep naming the old part until someone changes them.
- A published procedure does not lock the BOM, because nothing exists yet. Its kit stays as published, and EDIT on the BOM says so.
- The unit of measure stops changing once stock or a purchase order line counts in it, or once an assembly with copies names the part in its BOM. A different unit is a new part.
- A draft part in the BOM of an assembly with copies keeps its number and tier.
- Tracking stops changing once stock records exist, because they are stored by it.
- EDIT offers exactly the fields the server accepts: one rule in shared (`partFieldLock`) decides both.

## Stock record

| State | The page answers | Primary | Also | MORE |
|---|---|---|---|---|
| On hand | What is this, where, how many, and what happened to it? | | Label, count, adjust, move, record a test, STRIKE a test result under its row's MORE (reason required, human only), record calibration (human only) | CORRECT lot, serial or expiry (reason required), SCRAP (reason required) |
| Empty | Where did it go? | | Label | |

- The ledger is append-only. Corrections show in the ledger with old and new values.
- A serialized unit is on hand or not. No move leaves a fraction of one.
- An empty record takes no adjustment and no count. An installed unit comes back by a removal, and a build's output arrives by FINALIZE. Stock that turns up later is received as a new record.
- A pending test is a blank: fill it in or delete it. A result given stays. A person strikes it with a reason, it stays listed with who, when and why, it leaves the test status, and the retest is a new line.
- A move keeps the lot of a record that has one. A record with no lot can take one on a move, which fills in a blank. Any other lot change is a CORRECT.
- One serial names one unit of its part. A receipt, an output or a CORRECT refuses the serial of a unit that is on hand, installed in a unit we still have, or reserved for a work order that is not void or closed short. A unit that left stock, alone or inside its assembly, can be received again under its serial.
- A move joins the stock already at the target only when both have the same lot, expiry, calibration and test results. Otherwise the two stay separate records. A partial move that makes a new record gives it the expiry, the calibration and the test results of the source. After that, a result is struck on each record by itself.

## Reference data

Supplier, workcenter, project, user, dataset definition. These are directory entries, not commitments. They open for reading, and EDIT reveals the fields. Delete sits under MORE and only appears when nothing refers to the entry. A data point captured in a dataset is struck with a reason, not deleted. Once a dataset has points, each field keeps its name, type and unit, because the recorded values are read by them. A new field can still be added.
Supplier, workcenter, project, user, dataset definition. These are directory entries, not commitments. They open for reading, and EDIT reveals the fields. Delete sits under MORE and only appears when nothing refers to the entry. A data point captured in a dataset is struck with a reason, not deleted.

A role keeps its name while a sign-off of a published version or a draft names it. A sign-off finds its role by name. A new name is a new role.
