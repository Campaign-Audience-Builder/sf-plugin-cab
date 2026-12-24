/**
 * Example of a Custom Action: writes a tag into the description of each contact. For a changes-only run, it
 * removes the tag from the contacts that left the audience.
 */
global with sharing class TagContacts extends lb.CustomActionHandler implements lb.CustomAction.Delta {
	private static final Integer MAX_LENGTH = Contact.Description.getDescribe().getLength();

	global override lb.CustomAction.Result processMembers(lb.CustomAction.RunContext ctx) {
		String tag = tagOf(ctx);
		if (tag == null) {
			return lb.CustomAction.fail('The tag is empty.');
		}
		Map<Id, String> notes = new Map<Id, String>();
		lb.CustomAction.Result result = lb.CustomAction.ok();
		for (lb.CustomAction.Member member : ctx.members) {
			if (member.hasErrors()) {
				result.fail(member.id, 'An input has no value.');
			} else {
				notes.put(member.id, member.getString('note'));
			}
		}
		List<Contact> changed = new List<Contact>();
		for (Contact row : [SELECT Id, Description FROM Contact WHERE Id IN :notes.keySet() WITH USER_MODE]) {
			String note = notes.get(row.Id);
			String line = String.isBlank(note) ? tag : tag + ' ' + note;
			String current = without(tag, row.Description);
			// The same result for a second run: the old line goes, and the new line comes.
			String next = String.isBlank(current) ? line : current + '\n' + line;
			if (next.length() > MAX_LENGTH) {
				result.fail(row.Id, 'The description is too long.');
			} else if (next != row.Description) {
				changed.add(new Contact(Id = row.Id, Description = next));
			}
			notes.remove(row.Id);
		}
		for (Id missing : notes.keySet()) {
			result.fail(missing, 'The contact is not available.');
		}
		return save(changed, result);
	}

	// CAB resolves no input for each member here. Use the shared inputs and the Ids.
	global lb.CustomAction.Result processLeavers(lb.CustomAction.RunContext ctx) {
		String tag = tagOf(ctx);
		if (tag == null) {
			return lb.CustomAction.fail('The tag is empty.');
		}
		Set<Id> ids = new Set<Id>();
		for (lb.CustomAction.Member member : ctx.members) {
			ids.add(member.id);
		}
		List<Contact> changed = new List<Contact>();
		for (Contact row : [SELECT Id, Description FROM Contact WHERE Id IN :ids WITH USER_MODE]) {
			String next = without(tag, row.Description);
			if (next != row.Description) {
				changed.add(new Contact(Id = row.Id, Description = next));
			}
		}
		return save(changed, lb.CustomAction.ok());
	}

	private static String tagOf(lb.CustomAction.RunContext ctx) {
		String tag = ctx.getString('tag');
		return String.isBlank(tag) ? null : '[' + tag.trim() + ']';
	}

	private static String without(String tag, String description) {
		if (description == null) {
			return null;
		}
		List<String> kept = new List<String>();
		for (String line : description.split('\n')) {
			if (line != tag && !line.startsWith(tag + ' ')) {
				kept.add(line);
			}
		}
		return kept.isEmpty() ? null : String.join(kept, '\n');
	}

	private static lb.CustomAction.Result save(List<Contact> changed, lb.CustomAction.Result result) {
		List<Database.SaveResult> saved = Database.update(changed, false, AccessLevel.USER_MODE);
		for (Integer i = 0; i < saved.size(); i++) {
			if (!saved[i].isSuccess()) {
				result.fail(changed[i].Id, saved[i].getErrors()[0].getMessage());
			}
		}
		return result;
	}
}
