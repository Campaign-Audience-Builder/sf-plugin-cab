# The JSON file, version 1

One file holds one Custom Action. The file name is `<ApiName>.json`. [custom-action.schema.json](custom-action.schema.json) describes each key, and the import checks more rules than the schema. An unknown key is an error.

The file has no record Ids, no org name, and no date. All default values are texts, also numbers and booleans.

## Top level

| Key | Required | Meaning |
| --- | --- | --- |
| `format`, `schemaVersion` | yes | Always `"cab-custom-action"` and `1` |
| `apiName` | yes | Identifies the action in each org. Do not change it after the first import. |
| `name` | yes | The name that users see |
| `description`, `successMessage` | no | Texts for users. Maximum 15,000 and 255 characters. |
| `audienceObject` | yes | For example `"Contact"` |
| `apex` and `form` | Apex action | The class and the form |
| `flow` | Flow action | The flow and its variables. See [flow-contract.md](flow-contract.md). |
| `batchSize` | no | 1 to 2000 members in each batch |
| `requiredPermission` | no | API name of the custom permission that a user needs |
| `recordFields` | no | The fields of the audience object that the code reads, for example `"Account.Name"` |
| `dataStudio` | no | The Data Studio items that the form uses. Apex actions only. |

The file does not say if the action is available. A new action is unavailable, unless you import it with `--available`. An update keeps the setting of the org.

`apex` has the keys `class` and `changesOnly`. `changesOnly` is `true` only if the class implements `lb.CustomAction.Delta`.

## Form

`form.sections` is a list of `{ "id", "title", "collapsedByDefault" }`. `form.inputs` is the list of inputs, in the order of the form.

| Key of an input | Meaning |
| --- | --- |
| `apiName` | The name that the code uses. Maximum 85 characters. |
| `label`, `helpText` | Texts for users. A label has a maximum of 80 characters. |
| `inputKind` | See the next table |
| `bindingPolicy` | `fixedOnly`: a person gives the value. `dataOnly`: Salesforce data gives the value. `fixedOrData`: both are possible. |
| `required` | A person must give a value |
| `adminLocked` | A hidden input. Users do not see it, and the default always applies. |
| `sectionId` | The section, or `null` |
| `allowExclude` | A user can switch off this input for one use of the action. Only for an input that is not required and not hidden. |
| `defaultValue` | A fixed default, as a text |
| `defaultBinding` | A default from data. Use `defaultValue` or `defaultBinding`, not both. |
| `visibleWhen` | The rule that shows the input |

### Input kinds

| `inputKind` | Value in Apex | More keys |
| --- | --- | --- |
| `text`, `longText` | `getString` | |
| `number`, `decimal` | `getDecimal` | |
| `date` | `getDate` | `"2027-01-31"` |
| `datetime` | `getDatetime` | `"2027-01-31T09:00:00Z"` |
| `boolean` | `getBoolean` | `"true"` or `"false"` |
| `picklist` | `getString` | `picklistOptions`: list of `{ "label", "value" }`. An input that users see needs one option or more. Each option needs a label and a value. Each value occurs one time. |
| `sobject` | `getString` (a record Id) | `sobjectType`. The file cannot hold a default record. |
| `arrayScalar` | `getList` | `recordLimitDefault` (1 to 200) |
| `arrayObject` | `member.getRows` | `itemSchema`: list of `{ "key", "label", "dataType", "required" }`, and `recordLimitDefault` |
| `keyValueMap` | `getMap` | |

### Default bindings

| Binding | For the kinds | Example |
| --- | --- | --- |
| A field of the member | Text, number, date, and boolean kinds | `{ "kind": "recordField", "fieldPath": "Account.Owner.Email" }` |
| A Data Studio attribute | The same | `{ "kind": "dataAttribute", "attribute": "Contact.Recent_Gifts", "fieldAPIName": "Amount__c", "recordPosition": 1 }` |
| A Data Studio formula | The same | `{ "kind": "dataFormula", "formula": "Contact.Engagement_Score" }` |
| One field of related records | `arrayScalar` | `{ "kind": "arrayScalar", "mode": "relatedList", "attribute": "Contact.Recent_Gifts", "fieldAPIName": "Amount__c", "recordLimit": 5 }` |
| A fixed list | `arrayScalar` | `{ "kind": "arrayScalar", "mode": "staticList", "values": ["a", "b"] }` |
| Rows of related records | `arrayObject` | `{ "kind": "arrayObject", "attribute": "Contact.Recent_Gifts", "recordLimit": 20, "mappings": [{ "key": "amount", "dataType": "decimal", "sourceKind": "field", "fieldAPIName": "Amount__c" }] }` |
| Keys and values | `keyValueMap` | `{ "kind": "keyValueMap", "entries": [{ "key": "source", "binding": { "kind": "fixed", "dataType": "text", "value": "CAB" } }] }` |

- `anchorPath` is the lookup path from the audience object to the start object of the item. Example: the audience object is Contact, the attribute is `Account.Open_Cases`, and `anchorPath` is `"Account"`.
- `parameterValues` gives a value for each parameter of the attribute, for example `{ "minimum": "50" }`.

### Visibility

One condition:

```json
"visibleWhen": { "inputApiName": "channel", "operator": "equals", "value": "email" }
```

More conditions (maximum 20):

```json
"visibleWhen": {
  "logic": "custom",
  "customLogic": "1 AND (2 OR 3)",
  "conditions": [
    { "inputApiName": "channel", "operator": "equals", "value": "email" },
    { "inputApiName": "urgent", "operator": "equals", "value": "true" },
    { "inputApiName": "subject", "operator": "isSet" }
  ]
}
```

- `logic` is `all`, `any`, or `custom`. Use `customLogic` only for `custom`.
- The operators are `equals`, `notEquals`, `isSet`, and `isEmpty`.
- An input that controls others must be visible to users. It cannot have its own `visibleWhen`.

## Data Studio items

`dataStudio` has two lists: `attributes` and `formulas`. It holds each item that the form uses, also through other items. It has no item that the form does not use. One import in CAB Setup can create a maximum of 20 new items.

A key is `<Object>.<API name>`, for example `Contact.Recent_Gifts`. The object is the start object of the item.

### Attributes

```json
{
  "key": "Contact.Recent_Gifts",
  "name": "Recent gifts",
  "startObject": "Contact",
  "kind": "RelatedList",
  "steps": [
    {
      "object": "Gift__c",
      "direction": "child",
      "lookupField": "Contact__c",
      "relationship": "Gifts__r",
      "sortField": "Date__c",
      "sortDescending": true,
      "filterLogic": "all",
      "conditions": [
        {
          "number": 1,
          "field": "Amount__c",
          "operator": "Greater Than or Equal",
          "value": "10",
          "parameter": { "key": "minimum", "label": "Minimum amount" }
        }
      ]
    }
  ]
}
```

- `kind` is `SingleRecord`, `RelatedList`, or `Rollup`. A `Rollup` has `aggregateFunction` (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`) and, if it is not `COUNT`, `aggregateField`.
- An attribute has 1 to 5 `steps`. Each step goes to a `parent` or `child` object. A step can also use another attribute: `{ "attribute": "Account.Main_Contact" }`.
- `lookupField` is the lookup field between the two objects. For `child`, the field is on the child object.
- The operators of a condition are different from the operators of `visibleWhen`. They are: `Equal`, `Not Equal`, `Less Than`, `Greater Than`, `Less Than or Equal`, `Greater Than or Equal`, `Is Null`, `Starts With`, `Ends With`, `Contains`, `Does Not Contain`, `Includes`, `Excludes`, `Between`, `Is Within`, `Is Not Within`.
- `number` is a whole number from 1 to 999. `customFilterLogic` uses these numbers.
- The `label` of a parameter has a maximum of 80 characters. The `helpText` has a maximum of 255.
- With `"relativeDate": true`, `value` is a date word, for example `"THIS_YEAR"`.
- A condition with a `parameter` gets its value from each use of the attribute (`parameterValues`).

### Formulas

```json
{
  "key": "Contact.Engagement_Score",
  "name": "Engagement score",
  "object": "Contact",
  "expression": "ROUND([Total_Gifts] / 100, 2)",
  "returnType": "Number",
  "treatBlankAsZero": true
}
```

`[Total_Gifts]` is the attribute `Contact.Total_Gifts`. `{Base}` is the formula `Contact.Base`. A formula can use only items of the same object.

## Validate the file

`sf cab custom-action import --dry-run` checks the file and the org, and changes nothing. It names each problem with the path of the key, for example `form.inputs[2].defaultBinding.kind`.
