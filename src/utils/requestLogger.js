const { v4: uuidv4 } = require('uuid');
const { AsyncLocalStorage } = require('async_hooks');

const asyncLocalStorage = new AsyncLocalStorage();

const logIncomingRequests = (req, res, next) => {
  const requestId = req.headers['x-request-id'] || uuidv4();
  req.id = requestId;
  res.setHeader('x-request-id', requestId);

  asyncLocalStorage.run(new Map([['requestId', requestId]]), () => {
    next();
  });
};

module.exports = { logIncomingRequests, asyncLocalStorage };
