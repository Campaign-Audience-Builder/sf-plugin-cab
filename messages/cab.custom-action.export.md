# summary

Export Custom Actions to JSON files.

# description

Writes one file for each Custom Action. The file holds the form, the hidden values, and each Data Studio item that the action uses. It has no record Ids for these parts, so you can import it into a different org.

The command does not export an Apex action without a saved form. It does not export schedules.

# examples

- Export one Custom Action:

  <%= config.bin %> <%= command.id %> --target-org uat --name Send_To_Partner

- Export all Custom Actions to a folder:

  <%= config.bin %> <%= command.id %> --target-org uat --all --output-dir custom-actions --overwrite

# flags.all.summary

Export all Custom Actions.

# flags.name.summary

API name or name of a Custom Action. Use the flag again for more actions.

# flags.output-dir.summary

Folder for the files. The name of each file is the API name of the action.

# flags.overwrite.summary

Replace files that exist and have other content.
