# Promotion: sandbox to production

The code goes first. The JSON file goes second. The import stops for an action if its class or its active flow is not in the org.

If the project has its own deployment process, use that process for the code.

## Before you start

- The user confirmed the action in the sandbox.
- The JSON file in version control is equal to the action in the sandbox. Export the action again with `--overwrite`, and look at the difference.
- Both orgs have CAB 1.235.0 or newer.
- The user of the import has the permission set `CampaignAudienceBuilderAdmin`. To create Data Studio items, the user also needs the CAB permission Manage Data Attributes.
- The production org has the Named Credentials, the custom permission, the objects, and the fields that the action uses.

## With the CLI

Steps 1, 2, and 4 write to production. Get a "yes" from the user before each of them.

1. Deploy the code: the class with its test, or the flow.

   ```sh
   sf project deploy start -o prod -m ApexClass:TagContacts -m ApexClass:TagContactsTest \
     --test-level RunSpecifiedTests --tests TagContactsTest

   sf project deploy start -o prod -m Flow:Create_Contact_Tasks
   ```

2. For a flow, activate the new version in Setup > Flows. A deployment to production makes it inactive by default.
3. Show the plan. This command changes nothing.

   ```sh
   sf cab custom-action import -o prod --file custom-actions/Tag_Contacts.json --dry-run
   ```

4. Import the file.

   ```sh
   sf cab custom-action import -o prod --file custom-actions/Tag_Contacts.json
   ```

5. Do a check of the action in CAB Setup. A new action is unavailable, so users do not see it yet.
6. Make the action available in CAB Setup. Then the user runs it with a small audience.

To copy an action directly from one org to another, use `migrate`. It exports and imports. It never deploys code:

```sh
sf cab custom-action migrate --source-org uat -o prod --name Tag_Contacts --dry-run
```

### In a pipeline

The import asks no questions in a pipeline. Give each answer with a flag:

```sh
sf cab custom-action import -o prod --file custom-actions/Tag_Contacts.json \
  --missing-data-studio create --different-data-studio fail --yes --json
```

| Exit code | Meaning |
| --- | --- |
| 0 | All actions are imported or unchanged. A dry run also gives 0. |
| 1 | No action was imported. |
| 68 | Some actions were imported. The others are blocked or failed. |

## Without the CLI

1. In the sandbox, open CAB Setup > Custom Actions. Export the action as a file.
2. Create an outbound change set with the Apex class and its test class, or with the flow. Upload it to production.
3. In production, deploy the change set. For a flow, activate the version.
4. In production, open CAB Setup > Custom Actions. Import the file, look at the plan, and confirm.

If CAB Setup has no import, the CAB version is too old. Install the current version first.

## Data Studio items

- The file includes each Data Studio item that the action uses.
- The import finds an item by its key, for example `Contact.Recent_Gifts`. It creates a missing item after a "yes".
- One import in CAB Setup can create a maximum of 20 new items. For more items, use the CLI.
- The import never changes an item that exists. If the definition is different, the command asks if the action can use the item of the org.
- If an item does not fit, for example because it has a different kind, the import stops for this action. Create a new item with a different key in the sandbox, and use it in the action.

## Restore

Before an update, the import writes the old action to a folder next to the file. To restore the action, import the backup file:

```sh
sf cab custom-action import -o prod --file custom-actions/cab-backup-prod-20270115-0900/Tag_Contacts.json
```

The backup does not include the code. Deploy the old class, or activate the old flow version. The import does not delete new actions or new Data Studio items. Make a new action unavailable in CAB Setup.
