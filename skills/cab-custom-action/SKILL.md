---
name: cab-custom-action
description: Build, change, import, and promote a Custom Action for Campaign Audience Builder (CAB) in Salesforce, as an Apex class or a flow together with its JSON file. Use for "create a Custom Action", "send the audience to X", "do Y with each member of a CAB audience", "add an input to the Custom Action", or "move the Custom Action to production".
---

# CAB Custom Action

A Custom Action is a step that Campaign Audience Builder (CAB) runs for the members of an audience. It has two parts:

- **Code**: an Apex class or an autolaunched flow. You deploy it with the Salesforce CLI.
- **Configuration**: one JSON file, `custom-actions/<ApiName>.json`. It has the name, the form, and the Data Studio items. You import it with `sf cab custom-action import`, or in CAB Setup.

Data Studio is the part of CAB that defines reusable data: attributes (records, lists, and totals) and formulas.

Do not use this skill for audiences, filters, or automations that do not start from a CAB audience.

## Read these files when you need them

| File | Read it |
| --- | --- |
| [references/apex-contract.md](references/apex-contract.md) | Before you write or change an Apex class |
| [references/flow-contract.md](references/flow-contract.md) | Before you write or change a flow |
| [references/action-json.md](references/action-json.md) | Before you write or change the JSON file |
| [references/custom-action.schema.json](references/custom-action.schema.json) | To validate the JSON file |
| [references/promotion.md](references/promotion.md) | Before you move an action to another org |
| [assets/example/](assets/example/) | For a complete Apex action and a complete Flow action |

## Safety rules

1. Never write to a production org without a clear "yes" from the user for that step. A "yes" for the deployment is not a "yes" for the import.
2. Start in a sandbox or a scratch org. Show the user the org alias and the org type before the first write.
3. Never put a password, a token, or a key into the JSON file. This rule also applies to a hidden input. Use a Named Credential in the code.
4. Do not invent a Data Studio key for an item that exists. Take the key from an exported action or from the user. Tell the user which items are new.
5. Do not use record Ids in the JSON file or in the code. An Id is different in each org.
6. Make each operation safe to repeat. CAB can run the same member again.
7. A new version of a class or a flow must accept the inputs of the old version. Schedules can use the old inputs until the import is complete.
8. Do not add a backup file to version control. It can include hidden values.
9. Show the output of a failed command. Do not try to go around a check of the plugin, of CAB, or of the project.

## The loop

### 1. Ask

Ask only for what the request and the project do not answer:

- What must happen for each member, and on which object (for example Contact)?
- Must CAB also process the members who left the audience?
- Which values does a person set in the form? Which values come from Salesforce data? Which values are hidden?
- Is there an external system? Which Named Credential does it use?
- Which custom permission must a user have, if any?
- Apex or flow? Use a flow for simple record changes. Use Apex for callouts, lists of related records, an error for one member, or members who left.

### 2. Check the org

```sh
sf org display -o uat
sf cab custom-action list -o uat
```

Confirm the alias with the user. Stop if the org is production. If the action exists, export it and change the exported file:

```sh
sf cab custom-action export -o uat --name Tag_Contacts --output-dir custom-actions
```

If `sf cab` is not available, ask the user to install the plugin: `sf plugins install @campaign-audience-builder/sf-plugin-cab`. Without the plugin, use CAB Setup for the export and the import. [references/promotion.md](references/promotion.md) has the steps.

### 3. Write the code and the JSON file together

- Apex: the class, its test class, and `custom-actions/<ApiName>.json`.
- Flow: the flow, and `custom-actions/<ApiName>.json`.

Each input name in the code must be equal to an `apiName` in the JSON file. Compare them before you continue.

### 4. Deploy the code to the sandbox

```sh
# Apex
sf project deploy start -o uat -m ApexClass:TagContacts -m ApexClass:TagContactsTest \
  --test-level RunSpecifiedTests --tests TagContactsTest

# Flow
sf project deploy start -o uat -m Flow:Create_Contact_Tasks
```

If the project has its own deployment process, use that process.

### 5. Import the JSON file

```sh
sf cab custom-action import -o uat --file custom-actions/Tag_Contacts.json --dry-run
sf cab custom-action import -o uat --file custom-actions/Tag_Contacts.json --available
```

Show the plan to the user before the second command. The second command asks before it writes. If you cannot answer its questions, get a "yes" from the user first, and then add `--yes`. If the plan has new Data Studio items, also add `--missing-data-studio create`.

### 6. Verify in CAB

Ask the user to run the action in CAB with a small test audience. Then look at the result of the run and at the changed records. For an action with members who left, the user must also remove a member and run the action again. Do not continue until the user confirms the result.

### 7. Promote

Do the steps in [references/promotion.md](references/promotion.md) for each next org. Ask for a "yes" before each write to production.

## Without the CLI

Write the same files. The user deploys the code with a change set, and imports the JSON file in CAB Setup > Custom Actions. The loop and the safety rules stay the same.
