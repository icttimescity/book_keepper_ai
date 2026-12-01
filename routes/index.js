var express = require('express');
var router = express.Router();
var { LIBRARIES, DEFAULT_LIBRARY } = require('../services/libraries');

router.get('/', function(req, res) {
  res.render('index', { libraries: LIBRARIES, defaultLibrary: DEFAULT_LIBRARY });
});

module.exports = router;
