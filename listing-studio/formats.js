/* Output format profiles, shared by Listing Studio (browser) and the server renderer (Node).
   Sizes and safe areas are configuration, not template code: templates lay out against the safe area.

   NOTE: platform numbers below come from general knowledge and still need checking against each
   platform's current documentation (the docs could not be reached from the build environment).
   - instagram: 4:5 feed carousel. The profile grid shows a 3:4 crop, so the outer (1080 - 1012) / 2 = 34 px
     each side may be cut; text and logos stay inside the central 1012 px (the 60 px safe margins cover it).
   - facebook: 1:1 multi-photo post.
   - tiktok: 9:16 photo carousel; the app's UI covers the top, the bottom (caption, buttons) and the right edge. */
(function (root) {
  'use strict';
  const FORMATS = {
    instagram: {
      id: 'instagram', label: 'Instagram', w: 1080, h: 1350, aspect: '4:5',
      minSlides: 2, maxSlides: 10, mime: 'image/jpeg',
      safe: { top: 60, right: 60, bottom: 60, left: 60 },
      centerSafeW: 1012, berOnPhotoSlides: false
    },
    facebook: {
      id: 'facebook', label: 'Facebook', w: 1080, h: 1080, aspect: '1:1',
      minSlides: 1, maxSlides: 10, mime: 'image/jpeg',
      safe: { top: 60, right: 60, bottom: 60, left: 60 },
      centerSafeW: 1080, berOnPhotoSlides: false
    },
    tiktok: {
      id: 'tiktok', label: 'TikTok', w: 1080, h: 1920, aspect: '9:16',
      minSlides: 1, maxSlides: 35, mime: 'image/jpeg',
      safe: { top: 160, right: 140, bottom: 480, left: 60 },
      centerSafeW: 1080, berOnPhotoSlides: true // viewers can land on any slide, so every photo slide carries the BER
    }
  };
  if (typeof module === 'object' && module.exports) module.exports = FORMATS;
  else root.LISTING_FORMATS = FORMATS;
})(typeof self !== 'undefined' ? self : this);
