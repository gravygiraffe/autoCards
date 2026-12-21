/* Where decks, quizzes and progress are stored (see static/store.js):
   "local"   this browser's localStorage (GitHub Pages, or any static file server)
   "server"  the cards/ and questions/ folders, through app.py
app.py serves its own version of this file that sets "server", so this one is only used
when the site is served as plain files. */
window.AC_BACKEND = "local";
