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
  if ((doc.type === "Veteran" || doc.type === "Guardian") && doc.address) {
    emitPhone(doc.address.phone_day);
    emitPhone(doc.address.phone_eve);
    emitPhone(doc.address.phone_mbl);
  }
}