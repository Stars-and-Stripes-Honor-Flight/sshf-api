function(doc) {
  if (!doc.address) {
    return;
  }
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
  emitPhone(doc.address.phone_day);
  emitPhone(doc.address.phone_eve);
  emitPhone(doc.address.phone_mbl);
}