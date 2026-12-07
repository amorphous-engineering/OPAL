/**
 * How to write a procedure, for an agent. `procedures.guide` returns it; the MCP instructions tell
 * an agent to read it before it writes a procedure. Rules for one field are also in that field's
 * description, because an agent that skipped the guide still sees those.
 *
 * Every rule here answers a fault seen in a procedure an agent wrote: actions packed into a
 * paragraph, source tags and "[TBD]" in step text, tools listed as prose, yes/no fields for
 * "confirmed", invented durations, a general "abort" operation.
 */
export const PROCEDURE_GUIDE = `# Writing a procedure

A procedure is read by a person at the hardware, tools in hand, one step at a time. They tick each step as they do it, and the record of that run is kept and relied on. Write for that reader.

## Before you write

- Read the whole source first. Look up what the procedure will name: projects_list, roles_list, workcenters_list, and parts_list for each part and tool.
- Put your open questions to the person once, before you build. A value you do not have is asked for or left out. It is never guessed and never written into a step as "[assumed]" or "[TBD]": the reader at the hardware can act on neither.
- Create the whole procedure with one procedures_build call. Read it back with procedures_draft. Then tell the person what is still open, what you left out and why, and which steps would gain from a picture. You cannot attach pictures or publish. People do both.

## Structure

- Type "build": the work order produces a part. Give its outputs and kit. Type "op": the work acts on hardware that already exists, such as a repair, a test, an inspection or a launch.
- An OP is one stage of the work: one place, one setup, one result. Its title names the stage: "Remove the drive belt".
- A sub-step is one action that the person does and then ticks. An OP holds as many as the work has. A paragraph that holds several actions is several sub-steps. An OP with one or two long sub-steps usually has actions packed together.
- No OPs or steps for gathering tools or confirming that parts are on site. The work order kits the parts. An OP that opens or closes the record holds only values to record, such as a starting reading.
- A procedure reads like a page of a manual, even for a job done once, by one person, on their own hardware. Anyone qualified could pick it up and do the work. Nothing about one occasion goes in it: today's fault, a date, a diagnosis, one purchase order. Those belong on the work order or an issue. Nothing personal goes in it either: no person's name, no "we" or "your", no file path or script on someone's computer, no named shop or service. Name the model the procedure applies to, not one serial number.
- A contingency OP is worked only when its condition arises. Its title names the condition ("Tensioner bolt head rounded"), and its instructions begin "Work this operation if". Write one for each condition that can happen. Do not write a general abort operation.
- Set dependsOn only where an OP cannot start before another has ended. OPs are already listed in working order.

## Steps

- The title is the instruction: imperative, one action, with its value and unit. "Torque the three mounting bolts to 38 N·m", not "Mounting bolts". Sentence case.
- When the title says everything, send the title alone. That step shows as one row with a tick. Most steps should.
- Instructions hold only what the title could not: how, what done looks like, what to do when it does not go. Do not repeat the title. Do not state a purpose or describe the step ("This step records").
- Say what the person will see, not "ensure" or "verify" alone: "The belt sits in every groove of each pulley."
- One name for one thing, the same in every step. Use the part's name in OPAL.
- Name a figure where the reader needs it: "See the service manual, section 4.2, page 118."

## Sources

Give the source document, its revision and its section once, in the procedure description. Do not tag each step with it. Where one step departs from the source, or comes from the person, say so in that step in plain words.

## Callouts

warning: a person can be hurt. caution: hardware or the work can be damaged. info: neither. A callout sits on the sub-step it governs. It sits on the OP only when it holds for every step of the OP. It states the hazard and how to avoid it, and holds no action. Use few: people skip a page full of warnings.

## Data fields

A data field holds a value someone will read later, or a value with a limit: a torque, a pressure, a reading, a serial number, a photo. A number takes a unit and, where the source gives a limit, a spec. Completing a step already records that it was done, by whom and when. Do not add a yes or no field for "confirmed", "checked" or "torqued". The unit codes are in the units list returned with this guide; a unit not in the list is shown as written.

## Parts and tools

- A part the work uses up is a kit line with usage "consume", on the step that fits it.
- A tool that is a part in OPAL is a kit line with usage "tooling".
- Ordinary hand tools that are not parts go in one line of the procedure description, beginning "Tools:".
- Do not list parts or tools as prose in a step. Do not create a part in order to list it.
- When the hardware worked on is a serialized part in OPAL, name it with a unit slot on the first OP, not with a text field.

## Sign-offs, roles and times

- Leave signoffs out. Every step is stamped with who completed it. Add a sign-off only where the source or the person asks for an inspection or a witness. requiresSignoff adds a second slot, signed by a different person. A slot is authored by its role alone; its label comes from its position.
- Set strictSequence on an OP only when doing its sub-steps out of order would cause harm.
- Set performer only when the source says which role does the step.
- Set estimatedDurationMinutes only when the source or the person gives a time.
`;
