(() => {
  let fragment = location.hash;
  history.replaceState(null, "", "/");
  window.takeInvite = () => {
    const value = fragment;
    fragment = "";
    return value;
  };
})();
