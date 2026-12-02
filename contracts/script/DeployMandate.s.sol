// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {NovaMandate} from "../src/NovaMandate.sol";

/// @notice Deploys NovaMandate on Ethereum Sepolia against Circle USDC.
/// @dev Reads `SETTLEMENT_AGENT_KEY` (deployer = admin = settler = escrow) and
///      `TREASURY_AGENT_KEY` (treasury = its address) from env.
contract DeployMandate is Script {
    /// @notice Circle USDC on Ethereum Sepolia (supports EIP-2612 permit).
    address internal constant SEPOLIA_USDC = 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238;

    function run() external returns (NovaMandate mandate) {
        uint256 pk = vm.envUint("SETTLEMENT_AGENT_KEY");
        address agent = vm.addr(pk);
        address treasury = vm.addr(vm.envUint("TREASURY_AGENT_KEY"));

        vm.startBroadcast(pk);
        mandate = new NovaMandate(SEPOLIA_USDC, agent, agent, treasury);
        vm.stopBroadcast();

        console2.log("NovaMandate deployed at:", address(mandate));
        console2.log("Admin / settler / escrow:", agent);
        console2.log("Treasury:", treasury);
        console2.log("Chain id:", block.chainid);
    }
}
