# Flow contract

A Flow action starts one autolaunched flow for each batch of members.

## The flow

- The type is **Autolaunched Flow (No Trigger)**. A screen flow or a flow with a trigger does not work.
- The flow must be **active**. CAB runs the active version.
- Each input of the JSON file is a variable that is **Available for input**.

## The variable for the audience records

The flow needs one variable that receives the records:

- The data type is **Record**, with the audience object, for example Contact.
- **Allow multiple values (collection)** is on.
- In the JSON file, the input has `"dataType": "SObject"`, `"objectType": "Contact"`, and `"audienceRecords": true`. It has no `value`.

The records have the Id and the fields that `recordFields` names in the JSON file. Add each field that the flow reads to `recordFields`.

## Data types

| JSON `dataType` | Flow data type | Example of `value` |
| --- | --- | --- |
| `String` | Text | `"Call this contact"` |
| `Number` | Number | `"3"` |
| `Boolean` | Boolean | `"true"` |
| `Date` | Date | `"2027-01-31"` |
| `DateTime` | Date/Time | `"2027-01-31T09:00:00Z"` |
| `SObject` | Record | No value. A person selects the record in CAB Setup. |

`value` is always a text in the JSON file. The format has no other data types for a flow. Use Apex for a different kind of input.

A Flow action has no `form`, no hidden inputs, no `dataStudio`, and no separate batch for the members who left. Use Apex for these functions.

## Rules for the flow

- Do not put a Get Records, Create Records, Update Records, or action element into a loop. Collect the records in the loop, and write them one time after the loop.
- Make the flow safe to repeat. For example, look for an existing task before you create one.
- Add a fault path to each element that writes records.
- When you change the variables, keep the old variables. An action in CAB can still send them.

## Production

A deployment to production makes a new flow version **inactive** by default. Activate the version before the import: Setup > Flows > the flow > the version > **Activate**. If the flow has no active version, the import stops for this action.

An org can have the setting **Deploy processes and flows as active** (Setup > Process Automation Settings). Then the deployment needs flow tests with sufficient coverage.

## Example

Look at [Create_Contact_Tasks.flow-meta.xml](../assets/example/Create_Contact_Tasks.flow-meta.xml) and [Create_Tasks.json](../assets/example/Create_Tasks.json). The example is short on purpose: it has no fault path, and a second run creates the tasks again. Add both parts in a real flow.
