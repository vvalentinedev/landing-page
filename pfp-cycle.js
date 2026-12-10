(() => {
    const PFPS = [
        './assets/pfp/minecart-with-hopper.webp',
        './assets/pfp/cherry_boat.webp',
        './assets/pfp/bucket_of_axolotl.png',
    ];

    const img = document.querySelector('.hero-photo');
    if (!img) return;

    let index = 0;
    let preloaded = false;

    // Warm the cache on first interaction so the swap doesn't flash.
    const preload = () => {
        if (preloaded) return;
        preloaded = true;
        PFPS.slice(1).forEach((src) => { new Image().src = src; });
    };

    const next = () => {
        index = (index + 1) % PFPS.length;
        img.src = PFPS[index];
    };

    img.addEventListener('pointerenter', preload, { once: true });
    img.addEventListener('focus', preload, { once: true });
    img.addEventListener('click', next);
    img.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            next();
        }
    });
})();
