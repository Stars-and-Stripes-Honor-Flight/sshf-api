function(doc) {
  function emitPhone(raw) {
    if (raw === null || raw === undefined) {
      return;
    }
    var text = String(raw).trim();
    if (text.length > 4) {
      var num = text.replace(/[^0-9]/g, '');
      if (num.length > 0) {
        if ((num.length == 11) && (num.charAt(0) == '1')) {
          num = num.substring(1);
        }
        emit(num, null);
      }
    }
  }
  if ((doc.type == "VeteranApp") || (doc.type == "GuardianApp")) {
    if ((doc.disposition === undefined) || (doc.disposition == "Edited")) {
      var appStatus = doc.app_status || "New";
      if ((appStatus == "New") || (appStatus == "Hold")) {
        emitPhone(doc["Primary-Phone"]);
        emitPhone(doc["Mobile-Phone"]);
      }
    }
  }
}