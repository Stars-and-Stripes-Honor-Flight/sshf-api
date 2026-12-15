function(doc) {
  if (!doc.flight || typeof doc.flight !== "object" || typeof doc.flight.id !== "string") {
    return;
  }
  var flightId = doc.flight.id;
  if (flightId.length === 0 || flightId === "None") {
    return;
  }
  if (doc.type === "Veteran") {
    emit([flightId, "veterans"], null);
  } else if (doc.type === "Guardian") {
    var crewPos = doc.crew && typeof doc.crew === "object" && !Array.isArray(doc.crew)
      ? doc.crew.crew_position
      : "";
    var category = (typeof crewPos === "string" && crewPos.length > 0) ? "crew" : "guardians";
    emit([flightId, category], null);
  }
}
