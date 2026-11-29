function(doc) {
  if ((doc.type == "VeteranApp") || (doc.type == "GuardianApp")) {
    if ((doc.disposition === undefined) || (doc.disposition == "Edited")) {
      var appStatus = doc.app_status || "New";
      if ((appStatus == "New") || (appStatus == "Hold")) {
        if (typeof doc["Last-Name"] === "string") {
          var key = doc["Last-Name"].trim().replace(/['\. ]/g, '').toLowerCase();
          if (key) {
            emit(key, null);
          }
        }
      }
    }
  }
}