function(doc) {
  if ((doc.type == "VeteranApp") || (doc.type == "GuardianApp")) {
    var appStatus = doc.app_status || "New";
    if ((appStatus == "New") || (appStatus == "Hold")) {
      if (doc["Last-Name"]) {
        var key = doc["Last-Name"].replace(/['\. ]/g, '').toLowerCase();
        if (key) {
          emit(key, null);
        }
      }
    }
  }
}