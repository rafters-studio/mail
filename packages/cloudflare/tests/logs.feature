Feature: Logs carry opaque ids only

  @criterion-1
  Scenario: The operator's logs name a failure by its class and never carry a person's data
    Given failures whose error message holds an address, a Message-ID and a subject, at each Cloudflare path that logs a failure
    When mail meets each of them
    Then each logged line names the error's class, and no line holds the address, the Message-ID or the subject

  @criterion-2
  Scenario: A notice that fails is logged by its class, and the person is still answered
    Given a person sending from a mail app, and a notice that fails with an error whose message holds an address
    When a refusal makes the session tell the person
    Then the reply is still 250, and the line logged names the error's class and no address

  @criterion-3
  Scenario: The bridge writes a client's address only when the operator turns it on
    Given the bridge started with LOG_ADDRESS unset, then off, then on
    When a client connects from a known address and goes
    Then the address is in a log line only when it is on, and the Worker receives the address every time
