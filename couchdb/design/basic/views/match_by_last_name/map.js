function(doc) {
  if ((doc.name) && (doc.name.last)) {
    var key = doc.name.last.replace(/['\. ]/g, '').toLowerCase();
    if (key) {
      emit(key, null);
    }
  }
}