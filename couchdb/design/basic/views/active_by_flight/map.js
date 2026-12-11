function(doc) {
  if (((doc.type == "Veteran") || (doc.type == "Guardian")) && (doc.flight) && (doc.flight.id)) {
    emit([doc.flight.id, doc.type], null);
  }
}
