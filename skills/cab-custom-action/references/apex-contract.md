# Apex contract

CAB is a managed package with the namespace `lb`. A Custom Action class extends `lb.CustomActionHandler`.

## The class

```apex
global with sharing class TagContacts extends lb.CustomActionHandler implements lb.CustomAction.Delta {
	global override lb.CustomAction.Result processMembers(lb.CustomAction.RunContext ctx) {
		// all members (full run), or the members who joined (changes-only run)
		return lb.CustomAction.ok();
	}

	// only for lb.CustomAction.Delta
	global lb.CustomAction.Result processLeavers(lb.CustomAction.RunContext ctx) {
		return lb.CustomAction.ok();
	}
}
```

- The class and its methods must be `global`.
- The class needs a constructor without parameters.
- Implement `lb.CustomAction.Delta` only if the action must process the members who left. Then set `"changesOnly": true` in the JSON file. Without the interface, `changesOnly` must be `false`.
- An action with `Delta` can still get a full run. Then `processMembers` receives all members.

## `lb.CustomAction.RunContext`

| Member | Meaning |
| --- | --- |
| `members` | `List<lb.CustomAction.Member>`: the members of this batch |
| `records`, `recordIds` | The records and the Ids of this batch |
| `mode` | `lb.CustomAction.ActivationMode`: `FULL`, `JOINED`, or `LEFT` |
| `isFull()`, `isJoiners()`, `isLeavers()` | Tests for the mode |
| `isSubset` | True if the run has only a part of the audience |
| `audienceVersionId`, `audienceRunId` | The version and the run of the audience |
| `batchSize` | The batch size of the run |
| `getString(name)`, `getDecimal`, `getBoolean`, `getDate`, `getDatetime`, `getList`, `getMap`, `getValue` | A shared input: the same value for all members |

## `lb.CustomAction.Member`

| Member | Meaning |
| --- | --- |
| `id` | The Id of the member |
| `record`, `hasRecord()` | The record, with the fields of `recordFields` in the JSON file |
| `getString(name)` and the other `get` methods above | An input for this member |
| `getRows(name)` | The rows of an input of kind `arrayObject`: `List<Map<String, Object>>` |
| `hasErrors()`, `errors` | The inputs that CAB could not read for this member |

Use a method of the member for each input with the policy `fixedOrData` or `dataOnly`. Use a method of the context only for an input with the policy `fixedOnly`.

An input can be null: it is not required, the form does not show it, or the data is empty. Do a check for each value before you use it.

In a batch of members who left, CAB does not read the inputs that come from data of each member. Use the Ids and the shared inputs only. The record can also be missing.

## `lb.CustomAction.Result`

| Code | Meaning |
| --- | --- |
| `lb.CustomAction.ok()`, `ok(summary)` | The batch is complete |
| `lb.CustomAction.partial()`, `partial(summary)` | Some members failed |
| `lb.CustomAction.fail(message)` | The full batch failed |
| `result.fail(memberId, reason)` | This member failed. The result becomes partial. |
| `isSuccess()`, `isPartial()`, `isFailure()` | Tests for the status |
| `memberFailures`, `summary`, `errorMessage` | The contents of the result |

Return an error for one member with `result.fail(memberId, reason)`. Do not throw an exception for it, because an exception stops the full batch. Do not put personal data or secrets into a message.

## Rules for the code

- Process the batch with one query and one DML statement for each object. Never put a query or a DML statement into a loop of members.
- Make each operation safe to repeat. For records, use an upsert with an external Id, or compare before the update. For an external system, send a stable key, for example the run Id and the member Id.
- Use `WITH USER_MODE` and `AccessLevel.USER_MODE`, unless the user asks for system access and knows the effect.
- Do each callout before the first DML statement. Use a Named Credential.
- Select a `batchSize` that stays in the Salesforce limits. One transaction permits 100 callouts. Prefer one callout for many members.

## The test class

`lb.CustomAction.testContext()` builds a context without a CAB audience.

```apex
lb.CustomAction.RunContext ctx = lb.CustomAction.testContext()
	.withMode(lb.CustomAction.ActivationMode.FULL)
	.withInput('tag', 'VIP')                                        // a shared input
	.withMember(contact, new Map<String, Object>{ 'note' => 'A' })  // a record or an Id, and its inputs
	.withMemberError(otherId, 'note', 'UNAVAILABLE')                // a member with an input error
	.build();
lb.CustomAction.Result result = new TagContacts().processMembers(ctx);
```

Other methods: `withBatchSize`, `withSubset`, `withAudienceRunId`, `withAudienceVersionId`.

Write a test for each of these cases:

1. A full run with more than one member.
2. A second run with the same members. It must not make a second change.
3. A member with an input error. The other members must be complete.
4. An empty value for each input that is not required.
5. For `Delta`: members who left, with Ids only (`withMode(LEFT)`, `withMember(id, null)`).
6. For a callout: a success, an error status, and a timeout, with `HttpCalloutMock`.

Look at [TagContacts.cls](../assets/example/TagContacts.cls) and [TagContactsTest.cls](../assets/example/TagContactsTest.cls) for a complete example.
