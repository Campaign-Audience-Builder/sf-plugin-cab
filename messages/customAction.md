# reading

Reading the Custom Actions

# select

Select the Custom Actions to export

# exported

%s: %s

# skipped

%s was not exported. %s

# noActions

%s has no Custom Actions.

# error.version

This command needs CAB %s or newer. %s has CAB %s.

# error.version.actions

- Update Campaign Audience Builder to %s or newer in "%s". Then run the command again.

# error.unknownVersion

This command needs CAB %s or newer, but the version in %s is not known. Nothing was changed.

# error.unknownVersion.actions

- Use a user with the permission "View Setup and Configuration", so that the command can read the package version.

# warning.unpackaged

CAB is not a package in this scratch org, so its version is not known. The source must have the Custom Action checks of CAB %s.

# error.access

The user %s cannot use Custom Actions in %s. The command stopped, because a missing field gives an incomplete action:
  %s

# error.access.actions

- Assign the permission set "CampaignAudienceBuilderAdmin" to %s, for example: sf org assign permset --name CampaignAudienceBuilderAdmin --target-org %s

# error.classes

The user %s cannot read the type of the Apex classes in %s. The user needs the permission "View Setup and Configuration".

# error.notFound

%s has no Custom Action with this name: %s

# error.notFound.action

Show the names: sf cab custom-action list --target-org %s

# error.ambiguous

More than one Custom Action has the name "%s". Use the API name.

# error.noSelection

Select the Custom Actions to export.

# error.noSelection.action

Use --name one or more times, or use --all.

# error.nothingExported

Nothing was exported.
  %s

# error.sameFile

Two actions have the same file name %s.

# error.fileExists

These files exist and have other content. Nothing was written:
  %s

# error.fileExists.action

Use --overwrite to replace the files, or select a different --output-dir.

# warning.hidden

%s: this file includes hidden values for these inputs: %s. Don't store passwords in a Custom Action.

# warning.records

%s: these inputs use a Salesforce record, which is not in the file: %s. Select the record in the target org.

# warning.audienceRows

%s: these inputs receive all audience records in the old way, and are not in the file: %s. An update keeps them.

# warning.ids

%s: these values look like record Ids of this org. Check them before an import into a different org: %s
