/* Adapt Zotero's Info box to an unsaved Inbox citation. */
var NotableCitationDraft = {
  item(type, fields, title) {
    const item = new Zotero.Item(type);
    item.libraryID = Zotero.Libraries.userLibraryID;
    const names = this.names(item);
    const nativeFields = Object.fromEntries(Object.entries(fields).filter(([key]) => names.has(key) || key === 'creators'));
    item.fromJSON({itemType: type, ...nativeFields});
    const titleField = Zotero.ItemFields.getFieldIDFromTypeAndBase(item.itemTypeID, 'title') || 'title';
    item.setField(titleField, title);
    // Info box actions that commit immediately in the library may update this
    // transient item, but only Inbox approval may write a reference to Zotero.
    item.save = item.saveTx = async () => {};
    return item;
  },

  names(item) {
    return new Set(Zotero.ItemFields.getItemTypeFields(item.itemTypeID).map(id => Zotero.ItemFields.getName(id)));
  },

  fields(item, complete = false) {
    const data = item.toJSON();
    const titleField = Zotero.ItemFields.getFieldIDFromTypeAndBase(item.itemTypeID, 'title');
    const excluded = new Set(['title', Zotero.ItemFields.getName(titleField || Zotero.ItemFields.getID('title'))]);
    const fields = {};
    for (const key of this.names(item)) {
      if (!excluded.has(key) && (complete || key in data)) fields[key] = data[key] ?? '';
    }
    fields.creators = (data.creators || []).map(creator => 'name' in creator
      ? {creatorType: creator.creatorType, name: creator.name}
      : {creatorType: creator.creatorType, firstName: creator.firstName || '', lastName: creator.lastName || ''});
    return fields;
  },

  retarget(patch, type) {
    if (!patch || patch.item_type === type || Object.keys(patch.before).length) return patch;
    const item = this.item(patch.item_type, patch.fields, '');
    item.setType(Zotero.ItemTypes.getID(type));
    return {item_type: type, fields: this.fields(item, true), before: {}};
  },

  async lookup(value) {
    value = value.trim();
    const pmid = /^(?:PMID\s*:?\s*|https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/)?(\d+)\/?$/i.exec(value)?.[1];
    const doi = pmid ? null : Zotero.Utilities.cleanDOI(value);
    if (!doi && !pmid) throw Error('Enter one DOI or PMID.');
    const translate = new Zotero.Translate.Search();
    translate.setIdentifier(pmid ? {PMID: pmid} : {DOI: doi});
    const translators = await translate.getTranslators();
    if (!translators.length) throw Error('Zotero has no lookup provider for this identifier.');
    translate.setTranslator(translators);
    // Use the same search translators as Zotero’s Add Item by Identifier.
    // With libraryID false they return metadata without writing an item.
    let results;
    try { results = await translate.translate({libraryID: false, saveAttachments: false}); }
    catch (_) { throw Error('Zotero couldn’t retrieve a citation. Check the identifier and your connection, then try again.'); }
    const matched = (results || []).filter(item => {
      if (!item.title || !item.itemType) return false;
      if (pmid) return new RegExp('^PMID:\\s*' + pmid + '\\s*$', 'im').test(item.extra || '');
      const found = item.DOI || /^DOI:\s*(\S+)/im.exec(item.extra || '')?.[1];
      return Zotero.Utilities.cleanDOI(found || '')?.toLowerCase() === doi.toLowerCase();
    });
    if (matched.length !== 1) throw Error('Zotero couldn’t verify one citation for this identifier.');
    return matched[0];
  },

  async lookupInbox(evidence, types, currentType) {
    const titleKey = value => String(value || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') || '';
    const titles = new Set([...(evidence.front_title_keys || evidence.title_keys), evidence.metadata_title_key]
      .map(titleKey).filter(key => key.length >= 12));
    if (!titles.size) return;
    for (const [identifier, value] of [['DOI', evidence.doi], ['PMID', evidence.pmid]]) {
      if (!value) continue;
      try {
        const result = await this.lookup(identifier + ': ' + value);
        if (!titles.has(titleKey(result.title))) continue;
        const document_type = types[currentType] === result.itemType ? currentType
          : Object.keys(types).find(type => types[type] === result.itemType);
        if (!document_type) continue;
        const item = this.item(result.itemType, result, result.title);
        const fields = this.fields(item);
        if (!fields.creators.length) delete fields.creators;
        return {identifier, title: result.title, document_type,
          citation: {native: {item_type: result.itemType, fields, before: {}}}};
      } catch (_) {} // Leave the local draft available if a provider cannot answer.
    }
  },

  applyLookup(item, result, type) {
    const previous = this.item(Zotero.ItemTypes.getName(item.itemTypeID), this.fields(item), '');
    const found = this.item(result.itemType, result, '');
    const typeID = Zotero.ItemTypes.getID(type);
    if (previous.itemTypeID !== typeID) previous.setType(typeID);
    if (found.itemTypeID !== typeID) found.setType(typeID);
    const current = this.fields(previous);
    const incoming = this.fields(found);
    if (!incoming.creators.length) delete incoming.creators;
    // Preserve locally written Extra lines and update DOI/PMID identifiers.
    if (incoming.extra) {
      const lines = incoming.extra.split(/\r?\n/).filter(Boolean);
      const identifiers = new Set(lines.map(line => /^(DOI|PMID):/i.exec(line)?.[1].toUpperCase()).filter(Boolean));
      const existing = (current.extra || '').split(/\r?\n/).filter(line => line && !identifiers.has(/^(DOI|PMID):/i.exec(line)?.[1].toUpperCase()));
      incoming.extra = [...new Set([...existing, ...lines])].join('\n');
    }
    return this.item(type, {...current, ...incoming}, result.title);
  },

  async edit(ui, row, documentType, title, previous, parentKey = row.payload.parent) {
    const parent = parentKey ? await notableItem(parentKey) : null;
    if (parentKey && (!parent?.isRegularItem() || notableReviewItemInTrash(parent))) {
      throw Error('This Zotero reference is unavailable. Recheck Inbox before editing its citation.');
    }
    const seed = parent ? {item_type: Zotero.ItemTypes.getName(parent.itemTypeID), fields: this.fields(parent)}
      : await ui.readLocalReply('--local-check', {method: 'citation_draft', params: {identity: row.id, digest: row.digest, document_type: documentType}});
    const prior = this.retarget(previous, seed.item_type);
    const previouslyEdited = prior?.item_type === seed.item_type ? prior.fields : {};
    const item = this.item(seed.item_type, {...seed.fields, ...previouslyEdited}, title);
    const window = ui.view;
    if (!window || window.closed || ui.stopped) return;
    const evidence = row.payload.citation_lookup;
    const identifier = evidence?.doi || (evidence?.pmid ? 'PMID: ' + evidence.pmid : '');
    const args = {item, accepted: false, documentType, identifier, lookup: value => this.lookup(value),
      applyLookup: (current, result, currentDocumentType) => {
        const types = ui.latest.citation_types || {};
        const documentType = types[currentDocumentType] === result.itemType ? currentDocumentType
          : Object.keys(ui.latest.types).find(key => types[key] === result.itemType);
        const type = parent || !documentType ? Zotero.ItemTypes.getName(current.itemTypeID) : result.itemType;
        return {item: this.applyLookup(current, result, type), documentType: parent ? currentDocumentType : documentType || currentDocumentType,
          retainedType: type !== result.itemType};
      }};
    ui.citationDialogOpen = true;
    try {
      window.openDialog('chrome://notable/content/citation-details.xhtml', 'notable-citation-details',
        'chrome,dialog,modal,resizable,centerscreen', args);
    } finally {
      ui.citationDialogOpen = false;
    }
    if (args.error) throw Error(args.error);
    if (!args.accepted || window.closed) return;
    const edited = this.fields(args.item, true);
    const fields = {}, before = {};
    for (const [key, value] of Object.entries(edited)) {
      if (parent) {
        const original = seed.fields[key] ?? '';
        if (JSON.stringify(original) === JSON.stringify(value)) continue;
        before[key] = original;
      }
      fields[key] = value;
    }
    const patch = Object.keys(fields).length
      ? {item_type: Zotero.ItemTypes.getName(args.item.itemTypeID), fields, before} : null;
    return {title: args.item.getField('title', false, true), patch, documentType: args.documentType, lookedUp: args.lookedUp};
  },
};
