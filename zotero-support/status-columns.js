/* Show tags and the last committed link state without querying either device per row. */
var NotableStatusColumns = {
  syncRevealPref: 'notable.syncColumn.firstShown',
  readRevealPref: 'notable.readColumn.firstShown',
  syncStates: {
    unlinked: ['◇', 'Not linked to reMarkable'],
    synced: ['✓', 'Synced with reMarkable at the last check'],
    pending: ['↻', 'Waiting for the first sync to complete'],
    paused: ['Ⅱ', 'Sync with reMarkable is paused for this paper'],
    attention: ['!', 'The reMarkable link for this paper needs attention'],
  },
  readStates: {
    read: ['○', 'Read'],
    unread: ['●', 'Unread'],
    unset: ['—', 'No reading status set'],
  },
  byItem: new Map(),
  register(pluginID) {
    const options = {
      pluginID, enabledTreeIDs: ['main'],
      staticWidth: true, zoteroPersist: ['width', 'hidden', 'sortDirection'],
    };
    this.syncKey = Zotero.ItemTreeManager.registerColumn({
      ...options, dataKey: 'remarkable-sync-status', label: 'reMarkable', width: '100',
      htmlLabel: this.headerLabel('reMarkable', 'reMarkable sync status'),
      dataProvider: item => (item.libraryID === Zotero.Libraries.userLibraryID && this.byItem.get(item.key)) || 'unlinked',
      renderCell: (_index, data, column, _first, doc) => this.renderCell(this.syncStates[data], column, doc),
    });
    this.readKey = Zotero.ItemTreeManager.registerColumn({
      ...options, dataKey: 'remarkable-reading-status', label: 'Read', width: '56',
      htmlLabel: this.headerLabel('Read', 'Reading status'),
      dataProvider: item => {
        if (!item.isRegularItem() || item.isFeedItem || item.deleted) return '';
        const tags = NotableReadingStatus.tags(item).map(tag => tag.toLowerCase());
        if (tags.includes('unread')) return 'unread';
        return tags.includes('read') ? 'read' : 'unset';
      },
      renderCell: (_index, data, column, _first, doc) => this.renderCell(this.readStates[data], column, doc),
    });
    if (!this.syncKey || !this.readKey) Zotero.debug('reMarkable Sync: Zotero rejected a status column.');
  },
  headerLabel(label, tooltip) {
    // Both strings are fixed plugin labels. The nested span keeps Zotero's
    // truncation handler from removing the custom tooltip on mouseover.
    return `<span title="${tooltip}"><span style="pointer-events: none">${label}</span></span>`;
  },
  renderCell(state, column, doc) {
    const cell = doc.createElement('span');
    cell.className = `cell ${column.className}`;
    cell.style.textAlign = 'center';
    if (state) {
      const [symbol, label] = state;
      const icon = doc.createElement('span');
      icon.textContent = symbol;
      // Zotero removes titles from untruncated text cells on mouseover.
      // Nest the icon and make the whole cell the hover target.
      icon.style.pointerEvents = 'none';
      cell.append(icon);
      cell.title = label;
      cell.setAttribute('role', 'img');
      cell.setAttribute('aria-label', label);
    }
    return cell;
  },
  async reveal(window) {
    const {syncKey, readKey} = this;
    // Wait for Zotero's column picker, then apply defaults once per profile.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (window.closed || this.syncKey !== syncKey || this.readKey !== readKey) return;
      const revealSync = syncKey && !Zotero.Prefs.get(this.syncRevealPref, true);
      const revealRead = readKey && !Zotero.Prefs.get(this.readRevealPref, true);
      if (!revealSync && !revealRead) return;

      const columns = window.ZoteroPane?.itemsView?.tree?._columns;
      const entries = columns?.getAsArray() || [];
      const syncIndex = entries.findIndex(column => column.dataKey === syncKey);
      const readIndex = entries.findIndex(column => column.dataKey === readKey);
      if (revealSync && syncIndex >= 0 && !entries[syncIndex].disabled) {
        if (entries[syncIndex].hidden) columns.toggleHidden(syncIndex);
        Zotero.Prefs.set(this.syncRevealPref, true, true);
      }
      if (revealRead && readIndex >= 0 && !entries[readIndex].disabled && (!syncKey || syncIndex >= 0)) {
        if (entries[readIndex].hidden) columns.toggleHidden(readIndex);
        if (syncIndex >= 0 && readIndex !== syncIndex + 1) columns.setOrder(readIndex, syncIndex + 1);
        Zotero.Prefs.set(this.readRevealPref, true, true);
      }
      await Zotero.Promise.delay(250);
    }
  },
  update(snapshot) {
    if (!this.syncKey || !snapshot) return;
    const needsAttention = new Set([
      ...(snapshot.reviews || []).filter(row => row.kind === 'conflict' && row.payload?.type === 'paper'),
      ...(snapshot.deletions || []), ...(snapshot.local_deletions || []),
    ].map(row => row.payload?.cloud).filter(Boolean));
    for (const issue of snapshot.status?.result?.review || []) {
      if (issue.cloud && issue.kind !== 'keywords') needsAttention.add(issue.cloud);
    }
    const blocked = new Set(snapshot.blocked_collections || []);
    const byItem = new Map();
    const priority = ['synced', 'pending', 'paused', 'attention'];
    for (const link of snapshot.links || []) {
      const status = link.unavailable || blocked.has(link.collection) || needsAttention.has(link.cloud) ? 'attention'
        : link.paused ? 'paused' : link.revision && link.view_key ? 'synced' : 'pending';
      for (const key of [link.parent, link.source_key, link.view_key]) {
        if (key && priority.indexOf(status) > priority.indexOf(byItem.get(key))) byItem.set(key, status);
      }
    }
    if (byItem.size === this.byItem.size && [...byItem].every(([key, value]) => this.byItem.get(key) === value)) return;
    this.byItem = byItem;
    Zotero.ItemTreeManager.refreshColumns();
  },
  unregister() {
    if (this.syncKey) Zotero.ItemTreeManager.unregisterColumn(this.syncKey);
    if (this.readKey) Zotero.ItemTreeManager.unregisterColumn(this.readKey);
    this.syncKey = this.readKey = null;
    this.byItem.clear();
  },
};
