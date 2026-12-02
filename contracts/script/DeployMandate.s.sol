// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {NovaMandate} from "../src/NovaMandate.sol";

/// @notice Deploys NovaMandate against the HSP-listed USDC of the target chain.
/// @dev Reads `SETTLEMENT_AGENT_KEY` (deployer = admin = settler = escrow) and
///      `TREASURY_AGENT_KEY` (treasury = its address) from env.
contract DeployMandate is Script {
    /// @notice Circle USDC on Ethereum Sepolia (supports EIP-2612 permit).
    address internal constant SEPOLIA_USDC = 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238;
    /// @notice USDC on HashKey Chain testnet, as listed in the HSP merchant docs.
    address internal constant HSK_TESTNET_USDC = 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6;

    /// @notice USDC for the current chain; other chains must set `MANDATE_TOKEN`.
    function usdc() internal view returns (address) {
        if (block.chainid == 11155111) return SEPOLIA_USDC;
        if (block.chainid == 133) return HSK_TESTNET_USDC;
        return vm.envAddress("MANDATE_TOKEN");
    }

    function run() external returns (NovaMandate mandate) {
        uint256 pk = vm.envUint("SETTLEMENT_AGENT_KEY");
        address agent = vm.addr(pk);
        address treasury = vm.addr(vm.envUint("TREASURY_AGENT_KEY"));

        vm.startBroadcast(pk);
        mandate = new NovaMandate(usdc(), agent, agent, treasury);
        vm.stopBroadcast();

        console2.log("NovaMandate deployed at:", address(mandate));
        console2.log("Admin / settler / escrow:", agent);
        console2.log("Treasury:", treasury);
        console2.log("Chain id:", block.chainid);
    }
}
