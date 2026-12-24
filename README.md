# sf-plugin-cab

An sf CLI plugin that moves [Campaign Audience Builder](https://github.com/Campaign-Audience-Builder) (CAB) audiences and Custom Actions between Salesforce orgs.

Use it to copy audiences from a sandbox to production at a go-live, to keep a UAT org in step with production, or to keep audience definitions in version control. The plugin uses the orgs that your sf CLI already knows. There is no separate login.

## Install

The sf CLI asks before it installs a plugin that Salesforce did not sign. Only Salesforce can sign plugins for the sf CLI, so it asks for every plugin from another publisher. To install with no question, add the plugin to the allowlist of the sf CLI first:

```sh
sf plugins trust allowlist add --name @campaign-audience-builder/sf-plugin-cab
sf plugins install @campaign-audience-builder/sf-plugin-cab
```

Without the allowlist, `sf plugins install` asks one time if you want to continue. Answer `y`.

The package is published from this repository by GitHub Actions, with npm provenance. To check that the package you install was built from this repository, look for "Provenance" on the [npm page](https://www.npmjs.com/package/@campaign-audience-builder/sf-plugin-cab), or run `npm audit signatures` in a project that has the package.

To update the plugin, run `sf plugins update`.

You need:

- A current sf CLI that uses Node 22 or newer. Run `sf update` to get it. With an older sf CLI, the plugin stops and tells you to update.
- An alias for each org (`sf org login web --alias uat`).
- Campaign Audience Builder in each org.
- In the target org, create, edit, and delete access to the CAB objects. The permission set `CampaignAudienceBuilderUser` gives this access. For Custom Actions, you need the permission set `CampaignAudienceBuilderAdmin`.

## Your first migration in three commands

```sh
# 1. See which audiences the source org has.
sf cab audience list -o uat

# 2. See what an import into the target org would change. This changes nothing.
sf cab audience migrate --source-org uat --target-org prod --all --dry-run

# 3. Copy the audiences. The command shows the plan and asks one time before it changes the org.
sf cab audience migrate --source-org uat --target-org prod --all
```

Instead of `--all`, you can select audiences with `--name` (API name or name) and `--folder` (folder path, for example `"Marketing/EMEA"`). Without a selection flag, the command shows a list in which you select audiences.

When you select a Combination or Waterfall audience, the plugin also copies the audiences that it uses.

## Commands

| Command | What it does |
| --- | --- |
| `sf cab audience list` | Shows the audiences in an org, with API names, folders, and audiences that cannot be exported. |
| `sf cab audience export` | Writes the selected audiences to a JSON file. |
| `sf cab audience import` | Writes the audiences from a file into an org. Shows a plan first. |
| `sf cab audience migrate` | Export and import in one step. Keeps the export file. |
| `sf cab custom-action list` | Shows the Custom Actions in an org, and which of them cannot be exported. |
| `sf cab custom-action export` | Writes one JSON file for each selected Custom Action. |
| `sf cab custom-action import` | Writes the Custom Actions from files into an org. Shows a plan first. |
| `sf cab custom-action migrate` | Export and import in one step. Keeps the files. |

Run any command with `--help` for all flags and examples.

## How the import works

- An audience in the file is matched to a target audience by its **API name**, with no regard to letter case. A match is updated. An audience with no match is created.
- An audience without an API name cannot be matched, so the export skips it. Set an API name in the source org first.
- Each audience is written in **one transaction**. If a part fails, the target audience does not change.
- An update keeps the target audience version and sequence components. Schedules, run history, and campaign members stay linked.
- Audiences that did not change are not written. Thus a second run of the same import is fast and changes nothing.
- Folders, Filter Library templates, and outcome definitions are matched by their unique name, then by their name. The import can create missing ones. It never changes ones that exist in the target.
- A created outcome definition gets its configuration only: the definition, its latest version, and its conditions. Cohorts, control groups, and measurements stay in the source org.
- A Filter Library template that is a default template in the source org applies to every new audience in the target org. Before the import creates such a template, it asks if it stays a default template. The default answer is "no".
- CAB lets only its own UI create a Locked template link. If the import cannot create a template link, it imports the audience without the link and warns. The template conditions are then not part of the audience, so link the template again in the target org.
- Target audiences that are not in the file stay unchanged.
- Filter values that look like record Ids give a warning, because an Id from one org can be wrong in another org.

## Go-live: copy hundreds of audiences to production

Export from the sandbox one time, check the file, and import it:

```sh
sf cab audience export -o uat --all --output-file golive.json
sf cab audience import -o prod --file golive.json --dry-run
sf cab audience import -o prod --file golive.json
```

The plan screen shows the target org, the numbers of audiences to create, update, and skip, and each problem. If the connection fails during the import, run the same command again. The second run skips the audiences that are already imported.

## CI: import with no questions

In a pipeline, the command never asks. Give each answer with a flag. If an answer is necessary and no flag gives it, the command stops before any change and names the flag.

```sh
sf cab audience import -o prod --file audiences/golive.json \
  --missing-folders create \
  --missing-templates create \
  --missing-outcomes create \
  --template-defaults clear \
  --yes --json
```

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | All audiences were imported or are unchanged. |
| 1 | Nothing was changed, because of an error or a "no" answer. |
| 68 | Some audiences were imported, and some failed or were skipped. |

## Restore from a backup

Before the first change, the import writes a backup file of the target audiences that it updates, for example `cab-backup-prod-20261014-1412.json`. The backup file has the export format. To undo the import, import the backup file:

```sh
sf cab audience import -o prod --file cab-backup-prod-20261014-1412.json
```

The restore gives the updated audiences their previous definitions. It does not delete the audiences that the import created. The restore output lists them.

## Custom Actions

A Custom Action has two parts: code (an Apex class or a flow) and configuration (the name, the form, and the Data Studio items). The plugin moves the configuration. Deploy the code first, with your usual deployment process.

```sh
# 1. Write one JSON file for each Custom Action into the folder custom-actions.
sf cab custom-action export -o uat --all --output-dir custom-actions

# 2. See the plan. This changes nothing.
sf cab custom-action import -o prod --file custom-actions/Send_To_Partner.json --dry-run

# 3. Import the file. The command shows the plan and asks before it changes the org.
sf cab custom-action import -o prod --file custom-actions/Send_To_Partner.json
```

`export` and `list` need CAB 1.235.0 or newer. `import` and `migrate` need CAB 1.236.0 or newer, because that version checks each Custom Action when it is saved.

- **Match**: a file is matched to an action by its **API name**. A match is updated. An action with no match is created.
- **Availability**: a new action is unavailable, unless you use `--available`. An update keeps the setting of the org.
- **Code**: if the Apex class or the active flow is not in the org, the action is blocked. The plan shows the command to deploy it. The plugin never deploys code.
- **Data Studio**: the file includes the attributes and formulas that the action uses. The import creates a missing item after you agree. It never changes an item that exists.
- **Backup**: before an update, the import writes the old action to a folder `cab-backup-<alias>-<date>` next to the file. To restore the action, import the backup file.
- **Salesforce records**: a file has no record Ids. If an input has a Salesforce record as its default, the export leaves it out and names the input. An update keeps the record of the target.

**Hidden values.** An input can be hidden from users and have a default value. This value is in the exported file and in the backup, so that the action is complete. The commands warn you, and they never show the value in the output. Do not store passwords in a Custom Action. Do not add a file with hidden values to a public repository.

In a pipeline, give each answer with a flag:

```sh
sf cab custom-action import -o prod --file custom-actions/Send_To_Partner.json \
  --missing-data-studio create \
  --different-data-studio fail \
  --yes --json
```

`--different-data-studio use-target` uses the version of the org if a Data Studio item is different. The exit codes are the same as for audiences. A blocked action gives 68 if other actions were imported, and 1 if not.

## Skill for AI coding agents

The folder [skills/cab-custom-action](skills/cab-custom-action) has a skill for Claude Code, Codex, Cursor, and other agents that read `SKILL.md` files. With it, an agent can write the Apex class or the flow, write the JSON file, and import the action into a sandbox. It asks you before each write to production.

Copy the folder from this repository into your Salesforce project:

| Agent | Folder in the project |
| --- | --- |
| Claude Code | `.claude/skills/cab-custom-action/` |
| Codex | `.agents/skills/cab-custom-action/` |
| Cursor | `.agents/skills/cab-custom-action/` or `.cursor/skills/cab-custom-action/` |

The skill is not in the npm package.

## What the plugin does not copy

Schedules, scheduled actions, Apex classes, flows, run results, and campaign members stay in each org. The import does not delete target audiences, and it does not change Filter Library templates or outcome definitions that exist in the target.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
