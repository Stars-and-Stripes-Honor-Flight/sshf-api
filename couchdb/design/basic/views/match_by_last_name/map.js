function(doc) {
  if ((doc.type === "Veteran" || doc.type === "Guardian") && doc.name && typeof doc.name.last === "string") {
    var key = doc.name.last.trim().replace(/['\. ]/g, '').toLowerCase();
    if (key) {
      emit(key, null);
    }
  }
}