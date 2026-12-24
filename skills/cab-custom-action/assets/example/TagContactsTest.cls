@IsTest
private class TagContactsTest {
	@TestSetup
	static void createContacts() {
		insert new List<Contact>{
			new Contact(LastName = 'One', Description = 'First line'),
			new Contact(LastName = 'Two')
		};
	}

	@IsTest
	static void tagsEachMemberOneTime() {
		Contact one = contactOf('One');
		Contact two = contactOf('Two');
		lb.CustomAction.RunContext ctx = lb.CustomAction.testContext()
			.withMode(lb.CustomAction.ActivationMode.FULL)
			.withInput('tag', 'VIP')
			.withMember(one, new Map<String, Object>{ 'note' => 'Spring' })
			.withMember(two, null)
			.build();

		Assert.isTrue(ctx.isFull());
		Assert.isTrue(new TagContacts().processMembers(ctx).isSuccess());
		Assert.isTrue(new TagContacts().processMembers(ctx).isSuccess(), 'A second run is safe');

		Assert.areEqual('First line\n[VIP] Spring', contactOf('One').Description);
		Assert.areEqual('[VIP]', contactOf('Two').Description);
	}

	@IsTest
	static void removesTheTagFromMembersWhoLeft() {
		Contact one = contactOf('One');
		one.Description = 'First line\n[VIP] Spring';
		update one;
		lb.CustomAction.RunContext ctx = lb.CustomAction.testContext()
			.withMode(lb.CustomAction.ActivationMode.LEFT)
			.withInput('tag', 'VIP')
			.withMember(one.Id, null)
			.build();

		Assert.isTrue(ctx.isLeavers());
		Assert.isFalse(ctx.members[0].hasRecord());
		Assert.isTrue(new TagContacts().processLeavers(ctx).isSuccess());
		Assert.areEqual('First line', contactOf('One').Description);
	}

	@IsTest
	static void reportsAMemberWithAnInputError() {
		Contact one = contactOf('One');
		lb.CustomAction.RunContext ctx = lb.CustomAction.testContext()
			.withMode(lb.CustomAction.ActivationMode.JOINED)
			.withInput('tag', 'VIP')
			.withMember(contactOf('Two'), null)
			.withMemberError(one.Id, 'note', 'UNAVAILABLE')
			.build();

		lb.CustomAction.Result result = new TagContacts().processMembers(ctx);

		Assert.isTrue(result.isPartial());
		Assert.areEqual(new Set<Id>{ one.Id }, result.memberFailures.keySet());
		Assert.areEqual('[VIP]', contactOf('Two').Description);
	}

	@IsTest
	static void failsWithoutATag() {
		lb.CustomAction.RunContext ctx = lb.CustomAction.testContext()
			.withMode(lb.CustomAction.ActivationMode.FULL)
			.withMember(contactOf('One'), null)
			.build();
		Assert.isTrue(new TagContacts().processMembers(ctx).isFailure());
	}

	private static Contact contactOf(String lastName) {
		return [SELECT Id, LastName, Description FROM Contact WHERE LastName = :lastName];
	}
}
