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
    setIdentifier(id) { requests.push(JSON.parse(JSON.stringify(id))); }
    async getTranslators() { return ['fixture-translator']; }
    setTranslator(ids) { assert.deepEqual(ids, ['fixture-translator']); }
    async translate(options) {
      assert.equal(options.libraryID, false);
      assert.equal(options.saveAttachments, false);
      return returned;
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
  console.log('PASS: exact DOI and PMID lookup, unsaved metadata, draft type correction, and existing reference evidence');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
