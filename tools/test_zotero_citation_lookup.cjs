const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const allowed = {
  document: ['title', 'date', 'url', 'extra'],
  journalArticle: ['title', 'date', 'url', 'extra', 'DOI', 'publicationTitle', 'volume'],
};
const names = {1: 'document', 2: 'journalArticle'};
const ids = {document: 1, journalArticle: 2};
class Item {
  constructor(type) { this.data = {itemType: type}; }
  get itemTypeID() { return ids[this.data.itemType]; }
  fromJSON(data) { this.data = {...data}; }
  toJSON() { return this.data; }
  setField(field, value) { this.data[field] = value; }
  getField(field) { return this.data[field] || ''; }
  setType(id) {
    const type = names[id];
    assert.ok(type, 'Zotero Item.setType requires a numeric item type ID');
    this.data = {itemType: type, ...Object.fromEntries(Object.entries(this.data)
      .filter(([field]) => field === 'creators' || allowed[type].includes(field)))};
  }
}

async function main() {
  const requests = [];
  const article = {itemType: 'journalArticle', title: 'Published article', publicationTitle: 'Example Journal',
    DOI: '10.1234/example', date: '2025-06-01', volume: '42', extra: 'PMID: 12345678',
    creators: [{creatorType: 'author', firstName: 'Ana', lastName: 'Reader'}]};
  let returned = [article];
  class Search {
    setIdentifier(id) { this.identifier = id; requests.push(JSON.parse(JSON.stringify(id))); }
    async getTranslators() { return ['fixture-translator']; }
    setTranslator(ids) { assert.deepEqual(ids, ['fixture-translator']); }
    async translate(options) {
      assert.equal(options.libraryID, false);
      assert.equal(options.saveAttachments, false);
      return typeof returned === 'function' ? returned(this.identifier) : returned;
    }
  }
  const context = vm.createContext({Zotero: {Item, Translate: {Search}, Libraries: {userLibraryID: 1},
    Utilities: {cleanDOI: value => /10\.\d{4,}\/\S+/i.exec(value)?.[0]},
    ItemTypes: {getName: id => names[id], getID: type => ids[type]},
    ItemFields: {getItemTypeFields: id => allowed[names[id]], getName: field => field,
      getID: field => field, getFieldIDFromTypeAndBase: (_type, field) => field}}});
  vm.runInContext(fs.readFileSync('zotero-support/citation-draft.js', 'utf8'), context);
  const draft = context.NotableCitationDraft;
  assert.equal(await draft.lookup('https://doi.org/10.1234/EXAMPLE'), article);
  assert.equal(await draft.lookup('https://pubmed.ncbi.nlm.nih.gov/12345678/'), article);
  assert.deepEqual(requests, [{DOI: '10.1234/EXAMPLE'}, {PMID: '12345678'}]);
  await assert.rejects(draft.lookup('not an identifier'), /Enter one/);
  await assert.rejects(draft.lookup('PMID: 10000000'), /couldn’t verify/);
  returned = [article, article];
  await assert.rejects(draft.lookup('10.1234/example'), /couldn’t verify/);

  const editWindow = {openDialog(_url, _name, _features, args) {
    const result = args.applyLookup(args.item, article, args.documentType);
    Object.assign(args, result, {lookedUp: true, accepted: true});
  }};
  const ui = {view: editWindow, latest: {types: {unknown: 'Unknown', journal_article: 'Journal article'},
    citation_types: {unknown: 'document', journal_article: 'journalArticle'}},
    readLocalReply: async () => ({item_type: 'document', fields: {extra: 'Local note\nPMID: 999'}})};
  const row = {id: 'inbox-paper', digest: 'abc', payload: {}};
  const result = await draft.edit(ui, row, 'unknown', 'Untitled');
  assert.equal(result.title, article.title);
  assert.equal(result.documentType, 'journal_article');
  assert.equal(result.patch.item_type, 'journalArticle');
  assert.equal(result.patch.fields.volume, '42');
  assert.equal(result.patch.fields.extra, 'Local note\nPMID: 12345678');
  assert.equal(result.patch.fields.creators[0].lastName, 'Reader');

  const parent = new Item('journalArticle');
  parent.fromJSON({itemType: 'journalArticle', title: 'Existing reference', publicationTitle: 'Old Journal', volume: '7'});
  parent.isRegularItem = () => true;
  context.notableItem = async key => { assert.equal(key, 'PARENT23'); return parent; };
  context.notableReviewItemInTrash = () => false;
  const existing = await draft.edit(ui, row, 'journal_article', 'Existing reference', null, 'PARENT23');
  assert.equal(existing.patch.before.volume, '7');
  assert.equal(existing.patch.fields.volume, '42');
  assert.equal(parent.getField('volume'), '7', 'Lookup must leave the current Zotero item untouched');

  const evidence = {doi: '10.1234/example', pmid: '12345678', title_keys: ['published article']};
  returned = id => [id.DOI ? {...article, title: 'An unrelated cited article'} : article];
  const automatic = await draft.lookupInbox(evidence, ui.latest.citation_types, 'unknown');
  assert.equal(automatic.identifier, 'PMID', 'Try the other identifier when the first resolves to a different title');
  assert.equal(automatic.citation.native.fields.volume, '42');
  await assert.rejects(draft.lookup('10.9999/unrelated'), /couldn’t verify/);
  assert.equal(await draft.lookupInbox({...evidence, title_keys: ['Another paper title']}, ui.latest.citation_types), undefined);

  let persisted, previewCount = 0;
  context.Zotero.HTTP = {browserIsOffline: () => false};
  context.PathUtils = {join: (...parts) => parts.join('/')};
  context.IOUtils = {readUTF8: async () => persisted, writeUTF8: async (_path, text) => { persisted = text; }};
  vm.runInContext(fs.readFileSync('zotero-support/ui.js', 'utf8'), context);
  const controller = context.NotableUI;
  controller.statePath = 'fixture';
  controller.latest = {...ui.latest, config: {zotero_root: 'ROOT', tablet_root: 'TABLET'}, reviews: [{
    id: 'paper', digest: 'first', kind: 'inbox', status: 'pending',
    payload: {title: 'Published article', document_type: 'unknown', citation_lookup: evidence},
  }]};
  controller.readLocalReply = async (_mode, request) => {
    previewCount++;
    assert.equal(request.method, 'preview');
    assert.equal(request.params.citation.native.fields.volume, '42');
    return {filename: 'Reader_2025.pdf'};
  };
  await controller.loadInboxCitations();
  const candidate = controller.latest.reviews[0];
  await Promise.all([controller.prepareInboxCitation(), controller.prepareInboxCitation()]);
  assert.equal(candidate.payload.document_type, 'unknown', 'Lookup does not change the underlying review or approval evidence');
  assert.equal(previewCount, 1, 'Repeated Inbox checks share one lookup');
  assert.equal(controller.inboxCitations.get(controller.inboxCitationKey(candidate)).filename, 'Reader_2025.pdf');
  await controller.loadInboxCitations();
  await controller.prepareInboxCitation();
  assert.equal(previewCount, 1, 'A cached suggestion survives restart');
  const changed = {...candidate, digest: 'second'};
  assert.equal(controller.inboxCitations.get(controller.inboxCitationKey(changed)), undefined, 'A changed PDF cannot reuse a suggestion');
  controller.latest.reviews = [changed];
  controller.reviewDrafts.set(candidate.id, {digest: changed.digest, citation_edited: true});
  await controller.prepareInboxCitation();
  assert.equal(previewCount, 1, 'A manual citation takes priority');
  assert.equal(controller.inboxCitationKey({...changed, payload: {...changed.payload, parent: 'PARENT23'}}), null);
  console.log('PASS: DOI and PMID lookup, title matching, cached Inbox drafts, manual edits, and existing references');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
