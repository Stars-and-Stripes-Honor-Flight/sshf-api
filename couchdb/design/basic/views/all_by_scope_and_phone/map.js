function(doc) {
  if ((doc.type !== "Veteran" && doc.type !== "Guardian") || !doc.address) {
    return;
  }
  var ptype = doc.type;
  var pairing = "-";
  var pairingId = "";
  if (ptype == "Veteran") {
    pairing = (doc.guardian.name || "None");
    pairingId = (doc.guardian.id || "");
  }
  if (ptype == "Guardian") {
    pairing = "None";
    if ((doc.veteran.pairings) && (doc.veteran.pairings.length > 0)) {
      pairing = (doc.veteran.pairings[0].name || "None");
      pairingId = (doc.veteran.pairings[0].id || "");
    }
  }
  var flt = {};
  if (doc.flight) {
    flt = doc.flight;
  }
  function digitsFrom(raw) {
    if (typeof raw !== "string" || raw.length <= 4) {
      return null;
    }
    var num = raw.replace(/[^0-9]/g, '');
    if (num.length === 0) {
      return null;
    }
    if (num.length === 11 && num.charAt(0) === '1') {
      num = num.substring(1);
    }
    return num;
  }
  function scopeTuples() {
    return [
      ["all", ""],
      ["status", (flt.status || "")],
      ["flight", (flt.id || "")]
    ];
  }
  function emitPhone(raw, phoneType) {
    var digits = digitsFrom(raw);
    if (!digits) {
      return;
    }
    var val = {
      "type": ptype,
      "name": doc.name.first + " " + doc.name.last,
      "phone": raw,
      "city": doc.address.city + ", " + doc.address.state,
      "appdate": doc.app_date,
      "flight": (flt.id || "-"),
      "status": (flt.status || "-"),
      "pairing": pairing,
      "pairingId": pairingId,
      "matched_phone": raw,
      "matched_phone_type": phoneType
    };
    var scopes = scopeTuples();
    for (var s = 0; s < scopes.length; s++) {
      var scopeKind = scopes[s][0];
      var scopeValue = scopes[s][1];
      emit([scopeKind, scopeValue, ptype, "prefix", digits], val);
      if (digits.length >= 4) {
        emit([scopeKind, scopeValue, ptype, "last4", digits.slice(-4)], val);
      }
    }
  }
  var seen = {};
  var fields = [
    ["day", doc.address.phone_day],
    ["evening", doc.address.phone_eve],
    ["mobile", doc.address.phone_mbl]
  ];
  for (var i = 0; i < fields.length; i++) {
    var phoneType = fields[i][0];
    var raw = fields[i][1];
    var digits = digitsFrom(raw);
    if (!digits || seen[digits]) {
      continue;
    }
    seen[digits] = true;
    emitPhone(raw, phoneType);
  }
}