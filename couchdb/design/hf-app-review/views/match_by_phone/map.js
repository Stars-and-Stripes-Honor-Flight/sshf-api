function(doc) {
  if ((doc.type == "VeteranApp") || (doc.type == "GuardianApp")) {
    var appStatus = doc.app_status || "New";
    if ((appStatus == "New") || (appStatus == "Hold")) {
      function emitPhone(raw) {
        if ((raw) && (raw.length > 4)) {
          var num = String(raw).replace(/[^0-9]/g, '');
          if (num.length > 0) {
            if ((num.length == 11) && (num.charAt(0) == '1')) {
              num = num.substring(1);
            }
            emit(num, null);
          }
        }
      }
      emitPhone(doc["Primary-Phone"]);
      emitPhone(doc["Mobile-Phone"]);
    }
  }
}