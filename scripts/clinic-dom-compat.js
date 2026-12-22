/* DOM methods used by the clinic interface on older Safari versions. */
(function () {
  'use strict';
  function makeFragment(values) {
    var fragment = document.createDocumentFragment();
    for (var i = 0; i < values.length; i++) {
      var value = values[i];
      fragment.appendChild(value instanceof Node ? value : document.createTextNode(String(value)));
    }
    return fragment;
  }
  function install(proto, name, implementation) {
    if (proto && !proto[name]) {
      Object.defineProperty(proto, name, {value:implementation, configurable:true, writable:true});
    }
  }
  [Element.prototype, Document.prototype, DocumentFragment.prototype].forEach(function (proto) {
    install(proto, 'append', function () { this.appendChild(makeFragment(arguments)); });
    install(proto, 'prepend', function () { this.insertBefore(makeFragment(arguments), this.firstChild); });
    install(proto, 'replaceChildren', function () {
      var fragment = makeFragment(arguments);
      while (this.firstChild) this.removeChild(this.firstChild);
      this.appendChild(fragment);
    });
  });
  install(Element.prototype, 'remove', function () { if (this.parentNode) this.parentNode.removeChild(this); });
  install(Element.prototype, 'replaceWith', function () {
    if (this.parentNode) this.parentNode.replaceChild(makeFragment(arguments), this);
  });
  if (!('isConnected' in Node.prototype)) {
    Object.defineProperty(Node.prototype, 'isConnected', {configurable:true, get:function () {
      return !!(this.ownerDocument && this.ownerDocument.documentElement.contains(this));
    }});
  }
}());

